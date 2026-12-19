/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";
import { h } from "preact";

import { BrowserGatewayApp } from "./BrowserGatewayApp";
import { WORKSPACE_MAIN_INTERACTION_MESSAGE } from "./workspaceTabsBridge";

const baseProps = {
  authToken: "test-token",
  currentInstanceId: "default-window",
  workspaceName: "Default",
  routeByInstance: true,
  dataPlaneMode: "off" as const,
};

function stubBrowserGlobals() {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
}

describe("BrowserGatewayApp composer collapse and sidebar dismissal", () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1280,
    });
    stubBrowserGlobals();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalInnerWidth,
    });
  });

  it("collapses and expands the composer while preserving draft text", async () => {
    render(h(BrowserGatewayApp, { ...baseProps, browserShell: true }));

    const hideButton = await screen.findByRole("button", {
      name: "Hide composer",
    });
    expect(hideButton.getAttribute("aria-expanded")).toBe("true");

    const body = document.getElementById("browser-chat-composer-body");
    expect(body).toBeTruthy();
    expect(body?.hasAttribute("hidden")).toBe(false);

    const textarea = body?.querySelector("textarea");
    expect(textarea).toBeTruthy();
    fireEvent.input(textarea!, { target: { value: "keep my draft" } });
    expect(textarea!.value).toBe("keep my draft");

    fireEvent.click(hideButton);

    const showButton = screen.getByRole("button", { name: "Show composer" });
    expect(showButton.getAttribute("aria-expanded")).toBe("false");
    expect(body?.hasAttribute("hidden")).toBe(true);
    expect(
      document.querySelector(".browser-chat-composer-collapsed"),
    ).toBeTruthy();
    expect(
      document.querySelector(".browser-chat-composer-collapsed-pane"),
    ).toBeTruthy();

    fireEvent.click(showButton);

    expect(
      screen
        .getByRole("button", { name: "Hide composer" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(body?.hasAttribute("hidden")).toBe(false);
    expect(body?.querySelector("textarea")?.value).toBe("keep my draft");
  });

  it("closes the sidebar when clicking into the main area on narrow viewports, but not when clicking inside the sidebar", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 640,
    });
    render(h(BrowserGatewayApp, { ...baseProps, browserShell: true }));

    const showButton = await screen.findByRole("button", {
      name: "Show sidebar",
    });
    fireEvent.click(showButton);

    await screen.findByRole("button", { name: "Hide sidebar" });
    const sidebar = document.getElementById("desktop-sidebar");
    expect(sidebar).toBeTruthy();

    fireEvent.click(sidebar!);
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();

    const main = document.querySelector(".browser-main");
    expect(main).toBeTruthy();
    fireEvent.click(main!);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
    });
    expect(document.getElementById("desktop-sidebar")).toBeNull();
  });

  it("keeps the sidebar open when clicking into the main area on desktop-width viewports", async () => {
    render(h(BrowserGatewayApp, { ...baseProps, browserShell: true }));

    await screen.findByRole("button", { name: "Hide sidebar" });
    const main = document.querySelector(".browser-main");
    expect(main).toBeTruthy();
    fireEvent.click(main!);

    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
    expect(document.getElementById("desktop-sidebar")).toBeTruthy();
  });

  it("closes the browser shell sidebar on narrow viewports when the embedded VS Code workspace frame reports a main-area interaction, and leaves it open on desktop", async () => {
    render(h(BrowserGatewayApp, { ...baseProps, browserShell: true }));

    await screen.findByRole("button", { name: "Hide sidebar" });
    fireEvent.click(screen.getByRole("button", { name: "VS Code" }));

    const frame = screen.getByTitle("VS Code workspaces") as HTMLIFrameElement;
    expect(frame.hasAttribute("hidden")).toBe(false);

    // Desktop width: sidebar stays open.
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: WORKSPACE_MAIN_INTERACTION_MESSAGE },
        origin: window.location.origin,
        source: frame.contentWindow,
      }),
    );
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();

    // Narrow viewport (overlay sidebar): wrong origin is ignored.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 640,
    });
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: WORKSPACE_MAIN_INTERACTION_MESSAGE },
        origin: "https://example.invalid",
        source: frame.contentWindow,
      }),
    );
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();

    // Same-origin message from the workspace frame closes the overlay sidebar.
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: WORKSPACE_MAIN_INTERACTION_MESSAGE },
        origin: window.location.origin,
        source: frame.contentWindow,
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
    });
  });

  it("posts a main-area interaction message to the parent shell from an embedded workspace frame", async () => {
    const parentPostMessage = vi.fn();
    const originalParent = window.parent;
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: { postMessage: parentPostMessage },
    });
    try {
      render(
        h(BrowserGatewayApp, {
          ...baseProps,
          workspaceOnly: true,
          browserWorkspace: true,
        }),
      );

      const main = document.querySelector(".browser-layout");
      expect(main).toBeTruthy();
      fireEvent.click(main!);

      expect(parentPostMessage).toHaveBeenCalledWith(
        { type: WORKSPACE_MAIN_INTERACTION_MESSAGE },
        window.location.origin,
      );
    } finally {
      Object.defineProperty(window, "parent", {
        configurable: true,
        value: originalParent,
      });
    }
  });
});
