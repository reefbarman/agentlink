import type { GatewaySnapshot } from "./BrowserGatewayApp";
import { randomId } from "../../shared/randomId";

export interface AskAgentSendResponse {
  ok?: boolean;
  queued?: boolean;
  interjected?: boolean;
  error?: string;
  snapshot?: GatewaySnapshot;
}

export const ASK_AGENT_SEND_ACK_TIMEOUT_MS = 15_000;

export class AskAgentSendUnconfirmedError extends Error {
  constructor() {
    super(
      "Delivery not confirmed. Retry this message to check again without sending it twice.",
    );
  }
}

/** Retry delivery, never the model turn. Uncertain retries retain their message id. */
export class AskAgentSendTransport {
  private readonly messages = new Map<
    string,
    {
      id: string;
      body?: string;
      sessionId?: string;
      confirm?: (queued: boolean) => void;
      late?: (accepted: boolean) => void;
    }
  >();

  // Only authoritative snapshots count, never local optimistic rows or text matches.
  observe(foreground: GatewaySnapshot["session"]["foreground"]): void {
    if (!foreground) return;
    for (const { id, sessionId, confirm } of this.messages.values()) {
      if (!confirm || sessionId !== foreground.sessionId) continue;
      if (
        foreground.projectedMessages.some(
          (m) => m.role === "user" && m.id === id,
        )
      ) {
        confirm(false);
      } else if (foreground.messageQueue.some((m) => m.id === id)) {
        confirm(true);
      }
    }
  }
  private readonly requests = new Map<
    string,
    Promise<{ status: number; body: AskAgentSendResponse }>
  >();

  discardDraft(): void {
    // In-flight requests retain their own frozen payload. Editing the draft
    // starts a new submission, even if its text later matches an older one.
    for (const message of this.messages.values()) message.late?.(false);
    this.messages.clear();
  }

  // If both HTTP attempts failed, the live feed may still catch up. A retry
  // takes over this wait; changing drafts stops it without claiming delivery.
  waitForSnapshot(key: string, id: string): Promise<boolean> {
    const message = this.messages.get(key);
    if (!message || message.id !== id) return Promise.resolve(false);
    message.late?.(false);
    return new Promise((resolve) => {
      message.late = resolve;
      message.confirm = () => {
        this.messages.delete(key);
        resolve(true);
      };
    });
  }

  reserveMessageId(key: string): string {
    let message = this.messages.get(key);
    if (!message) {
      if (this.messages.size >= 16) throw new AskAgentSendUnconfirmedError();
      message = { id: randomId() };
      this.messages.set(key, message);
    }
    return message.id;
  }

  send(
    key: string,
    payload: Record<string, unknown>,
    authToken: string,
  ): Promise<{ status: number; body: AskAgentSendResponse }> {
    const id = this.reserveMessageId(key);
    const existing = this.requests.get(id);
    if (existing) return existing;
    if (this.requests.size >= 16) throw new AskAgentSendUnconfirmedError();
    const message = this.messages.get(key)!;
    message.late?.(false);
    message.late = undefined;
    message.body ??= JSON.stringify({ ...payload, id, acknowledge: true });
    message.sessionId =
      typeof payload.sessionId === "string" ? payload.sessionId : undefined;
    const observed = new Promise<{
      status: number;
      body: AskAgentSendResponse;
    }>((resolve) => {
      message.confirm = (queued) =>
        resolve({
          status: 200,
          body: {
            ok: true,
            queued,
            interjected: queued && payload.interject === true,
          },
        });
    });
    const request = this.deliver(message.body, authToken, observed).then(
      (result) => {
        // A network failure or server error is not proof of non-delivery. Keep
        // the id so retrying the restored draft cannot start a second turn.
        if (this.messages.get(key) === message) this.messages.delete(key);
        return result;
      },
    );
    this.requests.set(id, request);
    void request.finally(() => this.requests.delete(id)).catch(() => {});
    return request;
  }

  private async deliver(
    body: string,
    authToken: string,
    observed: Promise<{ status: number; body: AskAgentSendResponse }>,
  ): Promise<{ status: number; body: AskAgentSendResponse }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          observed,
          (async () => {
            const response = await fetch("/api/ask-agent/send", {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              signal: controller.signal,
              body,
            });
            const result = (await response.json()) as AskAgentSendResponse;
            if (response.status >= 500) throw new Error("send_unconfirmed");
            return { status: response.status, body: result };
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new AskAgentSendUnconfirmedError());
            }, ASK_AGENT_SEND_ACK_TIMEOUT_MS);
          }),
        ]);
      } catch {
        // The helper deduplicates this exact session/message id, including
        // requests still preparing a turn. Never generate a new id here.
      } finally {
        // Stop reading a stalled HTTP response once the stream confirms delivery.
        controller.abort();
        clearTimeout(timer);
      }
    }
    throw new AskAgentSendUnconfirmedError();
  }
}
