import { describe, expect, it, vi } from "vitest";

import {
  buildFocusSessionLink,
  FOCUS_SESSION_HANDOFF_TTL_MS,
  FocusSessionLinkHandler,
  parseFocusSessionLink,
  type PendingFocusSessionRequest,
} from "./FocusSessionLinkHandler.js";

describe("focus session links", () => {
  it("round-trips the session and folder through the link", () => {
    const link = buildFocusSessionLink({
      scheme: "vscode",
      extensionId: "agentlink.agentlink",
      sessionId: "s 1",
      folder: "/Users/me/my repo",
    });
    expect(link).toBe(
      "vscode://agentlink.agentlink/focus-session?session=s+1&folder=%2FUsers%2Fme%2Fmy+repo",
    );
    const url = new URL(link);
    expect(parseFocusSessionLink(url.pathname, url.search.slice(1))).toEqual({
      sessionId: "s 1",
      folder: "/Users/me/my repo",
    });
    expect(parseFocusSessionLink("/other", "session=s1")).toBeUndefined();
    expect(parseFocusSessionLink("/focus-session", "")).toBeUndefined();
  });
});

function harness(owned: Set<string>, now = { value: 1_000 }) {
  let pending: PendingFocusSessionRequest | undefined;
  const options = {
    ownsSession: (id: string) => owned.has(id),
    focusSession: vi.fn(async () => true),
    openFolderWindow: vi.fn(async () => undefined),
    readPending: async () => pending,
    writePending: async (request: PendingFocusSessionRequest) => {
      pending = request;
    },
    clearPending: async () => {
      pending = undefined;
    },
    now: () => now.value,
  };
  return {
    handler: new FocusSessionLinkHandler(options),
    options,
    pending: () => pending,
  };
}

describe("FocusSessionLinkHandler", () => {
  it("focuses a session this window owns directly", async () => {
    const { handler, options, pending } = harness(new Set(["s1"]));
    await handler.handle({ sessionId: "s1", folder: "/repo" });
    expect(options.focusSession).toHaveBeenCalledWith("s1");
    expect(options.openFolderWindow).not.toHaveBeenCalled();
    expect(pending()).toBeUndefined();
  });

  it("hands another window's session off through its project folder", async () => {
    const now = { value: 1_000 };
    const receiving = harness(new Set());
    await receiving.handler.handle({ sessionId: "s1", folder: "/repo" });
    expect(receiving.options.openFolderWindow).toHaveBeenCalledWith("/repo");
    expect(receiving.options.focusSession).not.toHaveBeenCalled();

    // The owning window shares the same storage and resumes on focus.
    const owning = harness(new Set(["s1"]), now);
    owning.options.readPending = async () => receiving.pending();
    owning.options.clearPending = receiving.options.clearPending;
    await owning.handler.resumePending();
    expect(owning.options.focusSession).toHaveBeenCalledWith("s1");
    expect(receiving.pending()).toBeUndefined();
  });

  it("leaves a hand-off for its owner and drops stale ones", async () => {
    const now = { value: 1_000 };
    const { handler, options, pending } = harness(new Set(), now);
    await handler.handle({ sessionId: "s1", folder: "/repo" });

    await handler.resumePending();
    expect(options.focusSession).not.toHaveBeenCalled();
    expect(pending()).toBeDefined();

    now.value += FOCUS_SESSION_HANDOFF_TTL_MS + 1;
    await handler.resumePending();
    expect(pending()).toBeUndefined();
  });
});
