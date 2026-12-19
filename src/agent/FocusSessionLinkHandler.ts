/**
 * Handles `<scheme>://<extension-id>/focus-session?session=<id>&folder=<path>`
 * links, such as the `open_url` passed to `Notification` lifecycle hooks.
 *
 * VS Code delivers an extension link to the most recently focused window,
 * which may not own the session. That window records the request in storage
 * shared by every window, then opens the session's project folder, which
 * brings forward the window that already has it open. That window picks the
 * request up when it gains focus.
 */

export const FOCUS_SESSION_LINK_PATH = "/focus-session";
/** A recorded hand-off older than this is ignored. */
export const FOCUS_SESSION_HANDOFF_TTL_MS = 60_000;

export interface FocusSessionLinkRequest {
  readonly sessionId: string;
  readonly folder?: string;
}

export interface PendingFocusSessionRequest {
  readonly sessionId: string;
  readonly folder: string;
  readonly createdAt: number;
}

export interface FocusSessionLinkHandlerOptions {
  /** True when this window has the session loaded. */
  ownsSession(sessionId: string): boolean;
  focusSession(sessionId: string): Promise<boolean>;
  /** Bring forward (or open) the window for this project folder. */
  openFolderWindow(folder: string): Promise<void>;
  readPending(): Promise<PendingFocusSessionRequest | undefined>;
  writePending(request: PendingFocusSessionRequest): Promise<void>;
  clearPending(): Promise<void>;
  now?(): number;
  log?(message: string): void;
}

export function buildFocusSessionLink(input: {
  readonly scheme: string;
  readonly extensionId: string;
  readonly sessionId: string;
  readonly folder?: string;
}): string {
  const params = new URLSearchParams({ session: input.sessionId });
  if (input.folder) params.set("folder", input.folder);
  return `${input.scheme}://${input.extensionId}${FOCUS_SESSION_LINK_PATH}?${params.toString()}`;
}

export function parseFocusSessionLink(
  path: string,
  query: string,
): FocusSessionLinkRequest | undefined {
  if (path !== FOCUS_SESSION_LINK_PATH) return undefined;
  const params = new URLSearchParams(query);
  const sessionId = params.get("session")?.trim();
  if (!sessionId) return undefined;
  const folder = params.get("folder")?.trim();
  return folder ? { sessionId, folder } : { sessionId };
}

export class FocusSessionLinkHandler {
  constructor(private readonly options: FocusSessionLinkHandlerOptions) {}

  async handle(request: FocusSessionLinkRequest): Promise<void> {
    if (this.options.ownsSession(request.sessionId)) {
      await this.focus(request.sessionId);
      return;
    }
    if (!request.folder) {
      this.log(`session ${request.sessionId} is not in this window`);
      return;
    }
    await this.options.writePending({
      sessionId: request.sessionId,
      folder: request.folder,
      createdAt: this.now(),
    });
    this.log(`handing session ${request.sessionId} to ${request.folder}`);
    await this.options.openFolderWindow(request.folder);
  }

  /** Call when this window gains focus or finishes restoring sessions. */
  async resumePending(): Promise<void> {
    const pending = await this.options.readPending();
    if (!pending) return;
    if (this.now() - pending.createdAt > FOCUS_SESSION_HANDOFF_TTL_MS) {
      await this.options.clearPending();
      return;
    }
    if (!this.options.ownsSession(pending.sessionId)) return;
    await this.options.clearPending();
    await this.focus(pending.sessionId);
  }

  private async focus(sessionId: string): Promise<void> {
    if (!(await this.options.focusSession(sessionId))) {
      this.log(`could not focus session ${sessionId}`);
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private log(message: string): void {
    this.options.log?.(`[focus-link] ${message}`);
  }
}
