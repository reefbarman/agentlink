import {
  AttachmentBlock,
  InkChatApp,
  controllerStatus,
  shellLayout,
  suspendForShell,
  takeInterjectableSubmissions,
  visibleControlOptions,
} from "./InkChatApp.js";
import { describe, expect, it, vi } from "vitest";

import type { AgentTurnEvent, AgentTurnInterjection } from "@agentlink/core";
import React from "react";
import type { ReleaseUpdateState } from "../../../../src/updates/releaseUpdateTypes.js";
import type { WorkspaceHost } from "@agentlink/workspace-host";
import {
  createStandaloneSessionController,
  type StandaloneSessionController,
} from "../sessionController.js";
import { buildActivityShelfItems } from "./ActivityShelf.js";
import { createRendererBakeoffFixture } from "./rendererBakeoffFixture.js";
import { render as renderInk } from "ink-testing-library";
import { useFocusManager, useInput } from "ink";
import { wordmarkLines } from "./Wordmark.js";

const picture = vi.hoisted(() =>
  vi.fn((_props: { src: Buffer; width: number }) => null),
);
vi.mock("ink-picture", () => ({ default: picture }));

/**
 * Reports Ink's active focus ID. Rendered after the app so React runs its
 * effect after the app's own effects in the same commit, including the
 * composer's input-listener registration.
 */
function FocusProbe({
  onActiveId,
  onEscape,
}: {
  readonly onActiveId: (id: string | undefined) => void;
  readonly onEscape: () => void;
}): null {
  useInput((_input, key) => {
    if (key.escape) onEscape();
  });
  const { activeId } = useFocusManager();
  React.useEffect(() => onActiveId(activeId), [activeId, onActiveId]);
  return null;
}

/**
 * Ink 8 applies autofocus in a separately scheduled render, and input written
 * before the composer is focused is dropped. `composerReady()` waits for that
 * focus instead of guessing a delay that a busy CI runner can exceed.
 */
function render(tree: React.ReactElement) {
  let composerFocused = false;
  let escapeHandled = false;
  const probe = (
    <FocusProbe
      onActiveId={(id) => {
        composerFocused = id === "composer";
      }}
      onEscape={() => {
        composerFocused = false;
        escapeHandled = true;
      }}
    />
  );
  const screen = renderInk(
    <>
      {tree}
      {probe}
    </>,
  );
  return {
    ...screen,
    rerender: (next: React.ReactElement) =>
      screen.rerender(
        <>
          {next}
          {probe}
        </>,
      ),
    composerReady: () =>
      vi.waitFor(() => {
        if (!composerFocused) throw new Error("Composer is not focused yet");
      }),
    escapeHandled: () =>
      vi.waitFor(() => {
        if (!escapeHandled)
          throw new Error("Escape has not been dispatched yet");
      }),
  };
}

function controllerFixture(): StandaloneSessionController {
  const fixture = createRendererBakeoffFixture();
  return {
    getState: () => fixture.projection,
    subscribe: () => () => undefined,
    initialize: vi.fn(),
    condense: vi.fn(),
    submit: vi.fn(),
    resumeInteraction: vi.fn(),
    cancel: vi.fn(async () => undefined),
    newSession: vi.fn(),
    listSessions: vi.fn(),
    selectSession: vi.fn(),
    listModels: vi.fn(async () => []),
    setModel: vi.fn(async () => undefined),
    setReasoningEffort: vi.fn(async () => undefined),
    listModes: vi.fn(async () => []),
    setMode: vi.fn(async () => undefined),
    refreshActivity: () => fixture.projection,
    refreshMcpState: vi.fn(async () => fixture.projection),
    observeCommand: vi.fn(),
    stopCommand: vi.fn(),
    steerBackgroundAgent: vi.fn(),
    stopBackgroundAgent: vi.fn(),
    respondToBackgroundApproval: vi.fn(),
    validatePendingInteraction: vi.fn(),
    acknowledgeBackgroundCommand: vi.fn(),
    addCommandRule: vi.fn(),
    runPrompt: vi.fn(),
    setInterjectionSource: vi.fn(),
    notifyBackgroundApproval: vi.fn(),
    notifyModeChanged: vi.fn(),
    cancelPrompts: vi.fn(),
    close: vi.fn(),
  } as StandaloneSessionController;
}

describe("Ink chat app", () => {
  it("hands Ctrl+Z suspension to Ink before stopping the process", async () => {
    const order: string[] = [];
    const suspendTerminal = vi.fn(
      async (callback?: () => void | Promise<void>) => {
        order.push("suspend");
        await callback?.();
        order.push("resume");
        return undefined as never;
      },
    );
    const suspendProcess = vi.fn((signal: NodeJS.Signals) => {
      order.push(signal);
    });

    await suspendForShell(suspendTerminal, suspendProcess);

    expect(suspendTerminal).toHaveBeenCalledOnce();
    expect(suspendProcess).toHaveBeenCalledWith("SIGTSTP");
    expect(order).toEqual(["suspend", "SIGTSTP", "resume"]);
  });

  it("renders Markdown transcript, session status, and multiline composer", () => {
    const controller = controllerFixture();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(screen.lastFrame()).toContain("◆ agentlink ▏");
    expect(screen.lastFrame()).toContain("▸ fixture-sess");
    expect(screen.lastFrame()).toContain("const sequence = 1000;");
    expect(screen.lastFrame()).not.toContain("```ts");
    expect(screen.lastFrame()).toContain("activity · 4 live");
    expect(stripAnsi(screen.lastFrame())).toContain(
      "Active work  awaiting_approval",
    );
    expect(screen.lastFrame()).toContain("◆ waiting for you");
    expect(screen.lastFrame()).toContain("⏎ send   ^j newline");
    screen.unmount();
  });

  it("shows one bounded update notice outside the transcript", () => {
    const controller = controllerFixture();
    const releaseUpdateState: ReleaseUpdateState = {
      identity: {
        product: "cli",
        version: "0.3.0",
        target: "darwin-arm64",
        development: false,
      },
      status: "available",
      automaticChecks: true,
      lastAttemptAt: null,
      checkedAt: null,
      retryAt: null,
      candidate: {
        version: "0.4.0",
        tag: "cli-v0.4.0",
        channel: "preview",
        target: "darwin-arm64",
        releaseUrl:
          "https://github.com/reefbarman/agentlink/releases/tag/cli-v0.4.0",
        instructionsUrl:
          "https://github.com/reefbarman/agentlink/blob/main/cli.md",
      },
      dismissedVersion: null,
      stale: false,
    };
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        releaseUpdateState={releaseUpdateState}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    const frame = screen.lastFrame() ?? "";
    expect(frame).toContain("AgentLink 0.4.0 available · /updates for details");
    expect(frame.split("AgentLink 0.4.0 available")).toHaveLength(2);
    screen.unmount();
  });

  it("starts with a compact branded composer and expands after submission", async () => {
    const baseController = controllerFixture();
    const projection = {
      ...baseController.getState(),
      phase: "idle" as const,
      transcript: [],
      thinking: [],
      tools: [],
      commands: [],
      backgroundAgents: [],
      pendingInteraction: undefined,
    };
    const listeners = new Set<
      (
        state: import("../sessionProjection.js").StandaloneSessionProjection,
        action: never,
      ) => void
    >();
    const controller = {
      ...baseController,
      getState: () => projection,
      subscribe: (
        listener: (
          state: import("../sessionProjection.js").StandaloneSessionProjection,
          action: never,
        ) => void,
      ) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as StandaloneSessionController;
    const onSubmit = vi.fn(async () => {
      const next = {
        ...projection,
        phase: "running" as const,
        transcript: [
          {
            id: "first-user",
            role: "user" as const,
            text: "Build the feature",
            turnId: "turn-1",
            streaming: false,
          },
        ],
      };
      for (const listener of listeners) listener(next, undefined as never);
    });
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(screen.lastFrame()).toContain(wordmarkLines()[1]);
    expect(screen.lastFrame()).toContain(
      "What would you like AgentLink to work on?",
    );
    expect(screen.lastFrame()).toContain("code · default model");
    expect(screen.lastFrame()).toContain("ready");
    expect(screen.lastFrame()).not.toContain("prompt writes");
    await screen.composerReady();
    screen.stdin.write("Build the feature");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("❯ you"),
    );
    expect(screen.lastFrame()).toContain("prompt writes");
    screen.unmount();
  });

  it("renders every visible user and assistant label", () => {
    const controller = controllerFixture();
    const projection = {
      ...controller.getState(),
      phase: "idle" as const,
      transcript: [
        {
          id: "user-1",
          role: "user" as const,
          text: "First request",
          turnId: "turn-1",
          streaming: false,
        },
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "First answer",
          turnId: "turn-1",
          streaming: false,
        },
        {
          id: "user-2",
          role: "user" as const,
          text: "Second request",
          turnId: "turn-2",
          streaming: false,
        },
      ],
      thinking: [],
      tools: [],
      commands: [],
      backgroundAgents: [],
      pendingInteraction: undefined,
      execution: undefined,
    };
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    const frame = stripAnsi(screen.lastFrame());

    expect(frame.match(/❯ you/g)).toHaveLength(2);
    // Session header plus the assistant message label.
    expect(frame.match(/◆ agentlink/g)?.length).toBeGreaterThanOrEqual(2);
    expect(frame).not.toMatch(/\bAgent\b/);
    screen.unmount();
  });

  it("renders collapsed tools, expands details with Enter, and keeps response spacing", async () => {
    const baseController = controllerFixture();
    const projection = {
      ...baseController.getState(),
      phase: "idle" as const,
      transcript: [
        {
          id: "user-2",
          role: "user" as const,
          text: "Second request",
          turnId: "turn-2",
          streaming: false,
        },
        {
          id: "assistant-2",
          role: "assistant" as const,
          text: "**Done** with the tool call.",
          turnId: "turn-2",
          streaming: false,
        },
      ],
      thinking: [],
      tools: [
        {
          toolCallId: "tool-2",
          turnId: "turn-2",
          sequence: 2,
          toolName: "read_file",
          effect: "read" as const,
          status: "completed" as const,
          displayInput: { path: "src/index.ts" },
        },
      ],
      commands: [],
      backgroundAgents: [],
      pendingInteraction: undefined,
      execution: undefined,
    };
    const controller = {
      ...baseController,
      getState: () => projection,
    } as StandaloneSessionController;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    const frame = stripAnsi(screen.lastFrame());

    expect(frame).toContain("▸ ✓ 1 tool · read_file   ⏎ expand");
    expect(frame).not.toContain('"path":"src/index.ts"');
    expect(frame).toMatch(/⏎ expand[^\n]*\n▏[^\S\n]*\n▏ ◆ agentlink/);
    expect(frame).toContain("Done with the tool call.");
    expect(frame).not.toContain("**Done**");
    expect(frame).not.toContain("Working");

    screen.stdin.write("\t");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain(
        'input   {"path":"src/index.ts"}',
      ),
    );
    expect(stripAnsi(screen.lastFrame())).toContain("▾");
    screen.unmount();
  });

  it("focuses, navigates, and expands the activity shelf by keyboard", async () => {
    const controller = controllerFixture();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await nextInputDispatch();
    screen.stdin.write("\t");
    await nextInputDispatch();
    screen.stdin.write("\t");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("activity · 4 live · focused"),
    );
    screen.stdin.write(" ");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain(
        "Execution accounting not available yet",
      ),
    );
    screen.unmount();
  });

  it("adds the private failure cause to a generic turn error", () => {
    const failed = {
      status: "failed",
      turnId: "turn-1",
      error: {
        code: "turn_execution_failed",
        category: "internal",
        message: "Turn execution failed",
        retryable: false,
      },
    } as unknown as Parameters<typeof controllerStatus>[0];
    expect(controllerStatus(failed)).toBe("Error: Turn execution failed");
    expect(controllerStatus(failed, "Socket closed (HTTP 502)")).toBe(
      "Error: Turn execution failed: Socket closed (HTTP 502)",
    );
  });

  it("keeps the composer taking input after Escape", async () => {
    const controller = controllerFixture();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("\u001b");
    // Wait for Ink to dispatch the lone ESC, rather than guessing when its
    // parser timer has fired and risking an Alt-key sequence on busy runners.
    await screen.escapeHandled();
    // Escape also clears Ink's focus. Wait for the app's refocus effect and
    // the composer's input-listener registration before sending more text.
    await screen.composerReady();
    screen.stdin.write("still typing");
    await vi.waitFor(
      () => expect(stripAnsi(screen.lastFrame())).toContain("still typing"),
      { timeout: 5_000 },
    );
    screen.unmount();
  });

  it("opens the full TODO list directly with Ctrl+T", async () => {
    const controller = controllerFixture();
    const projection = {
      ...controller.getState(),
      todos: [
        {
          id: "todo-current",
          content: "Implement current item",
          activeForm: "Implementing current item",
          status: "in_progress" as const,
        },
        {
          id: "todo-next",
          content: "Validate next item",
          activeForm: "Validating next item",
          status: "pending" as const,
        },
      ],
    };
    const todoController = {
      ...controller,
      getState: () => projection,
    } as StandaloneSessionController;
    const screen = render(
      <InkChatApp
        controller={todoController}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(
      buildActivityShelfItems(projection).find((item) => item.id === "tasks"),
    ).toMatchObject({ summary: "● Implementing current item" });
    expect(screen.lastFrame()).not.toContain("Validate next item");
    await nextInputDispatch();
    screen.stdin.write("\u0014");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("○ Validate next item"),
    );
    expect(stripAnsi(screen.lastFrame())).toContain("❯ ▾ TODO");
    expect(screen.lastFrame()).toContain("· focused");
    screen.unmount();
  });

  it("keeps transcript and activity regions bounded across terminal heights", () => {
    expect(shellLayout(24, 5)).toEqual({
      transcriptRows: 11,
      activityRows: 7,
    });
    expect(shellLayout(14, 5)).toEqual({
      transcriptRows: 4,
      activityRows: 4,
    });
  });

  it("keeps the selected option visible in long control lists", () => {
    const options = Array.from({ length: 15 }, (_, index) => ({
      id: `option-${index}`,
      label: `Option ${index}`,
    }));

    expect(visibleControlOptions(options, 14, 10)).toMatchObject([
      { index: 5, option: { id: "option-5" } },
      { index: 6 },
      { index: 7 },
      { index: 8 },
      { index: 9 },
      { index: 10 },
      { index: 11 },
      { index: 12 },
      { index: 13 },
      { index: 14, option: { id: "option-14" } },
    ]);
  });

  it("presents keyboard controls and resolves selected options", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const response = presentControl!({
      id: "control-1",
      title: "Choose action",
      body: ["Review the exact action"],
      options: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Deny", tone: "danger" },
      ],
    });
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Choose action"),
    );
    screen.stdin.write("\u001b[B");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await expect(response).resolves.toEqual({
      requestId: "control-1",
      cancelled: false,
      optionId: "deny",
    });
    screen.unmount();
  });

  it("cancels an outstanding control when the TUI unmounts", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const response = presentControl!({
      id: "approval-on-exit",
      title: "Review write",
      body: ["src/index.ts"],
      options: [{ id: "deny", label: "Deny" }],
      cancellable: false,
    });
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Review write"),
    );

    screen.unmount();

    await expect(response).resolves.toEqual({
      requestId: "approval-on-exit",
      cancelled: true,
    });
  });

  it("ticks multi-select options with Space and opens on the preselected option", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );
    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const options = ["Tests", "Docs", "Lint"].map((label) => ({
      id: label,
      label,
    }));
    const multi = presentControl!({
      id: "pick-many",
      kind: "question",
      title: "Pick",
      body: ["What?"],
      options,
      multiSelect: true,
    });
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("[ ] Docs"),
    );
    screen.stdin.write(" ");
    await nextInputDispatch();
    screen.stdin.write("\u001b[B");
    await nextInputDispatch();
    screen.stdin.write("\u001b[B");
    await nextInputDispatch();
    screen.stdin.write(" ");
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("[x] Lint"),
    );
    screen.stdin.write("\r");
    await expect(multi).resolves.toEqual({
      requestId: "pick-many",
      cancelled: false,
      optionIds: ["Tests", "Lint"],
    });

    const single = presentControl!({
      id: "pick-one",
      kind: "question",
      title: "Pick one",
      body: ["Which?"],
      options,
      initialOptionId: "Docs",
      input: { placeholder: "Optional note" },
    });
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("❯ Docs"),
    );
    screen.stdin.write("ok");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await expect(single).resolves.toEqual({
      requestId: "pick-one",
      cancelled: false,
      optionId: "Docs",
      text: "ok",
    });
    screen.unmount();
  });

  it("uses Ctrl+C to terminate an active approval instead of denying it", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const response = presentControl!({
      id: "approval-cancel",
      kind: "approval",
      title: "Review write",
      body: ["src/index.ts"],
      options: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Deny" },
      ],
      cancellable: false,
    });
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Review write"),
    );
    screen.stdin.write("\u0003");

    await expect(response).resolves.toEqual({
      requestId: "approval-cancel",
      cancelled: true,
      terminate: true,
    });
    await vi.waitFor(() =>
      expect(controller.cancel).toHaveBeenCalledWith("Cancelled from TUI"),
    );
    expect(controller.resumeInteraction).not.toHaveBeenCalled();
    screen.unmount();
  });

  it("cancels and clears an active control when its prompt signal aborts", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
          signal?: AbortSignal,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );
    const abort = new AbortController();

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const response = presentControl!(
      {
        id: "question-abort",
        kind: "question",
        title: "Agent question",
        body: ["Still needed?"],
        options: [{ id: "yes", label: "Yes" }],
      },
      abort.signal,
    );
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Agent question"),
    );
    abort.abort("Session closing");

    await expect(response).resolves.toEqual({
      requestId: "question-abort",
      cancelled: true,
    });
    await vi.waitFor(() =>
      expect(screen.lastFrame()).not.toContain("Still needed?"),
    );
    screen.unmount();
  });

  it("collects typed answers in the control panel", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    const response = presentControl!({
      id: "question-1",
      kind: "question",
      title: "Agent question",
      body: ["What should change?"],
      input: { placeholder: "Type answer" },
    });
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Agent question"),
    );
    screen.stdin.write("Use the shared contract");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await expect(response).resolves.toMatchObject({
      requestId: "question-1",
      cancelled: false,
      text: "Use the shared contract",
    });
    screen.unmount();
  });

  it("opens the control centre from Ctrl+O", async () => {
    const controller = controllerFixture();
    const onOpenControlCenter = vi.fn();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        onOpenControlCenter={onOpenControlCenter}
      />,
    );

    await nextInputDispatch();
    screen.stdin.write("\u000f");
    await nextInputDispatch();
    expect(onOpenControlCenter).toHaveBeenCalledOnce();
    screen.unmount();
  });

  it("keeps the composer editable while a submitted turn is still active", async () => {
    const controller = controllerFixture();
    let finishSubmit: (() => void) | undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSubmit = resolve;
        }),
    );
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("first prompt");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("first prompt"),
    );
    screen.stdin.write("draft while working");
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("draft while working"),
    );
    finishSubmit!();
    screen.unmount();
  });

  it("queues additional submissions and runs them in order", async () => {
    const controller = controllerFixture();
    const resolvers: Array<() => void> = [];
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("first");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("first"));
    screen.stdin.write("second");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("1 queued messages"),
    );
    expect(onSubmit).toHaveBeenCalledTimes(1);
    resolvers.shift()!();
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("second"));
    resolvers.shift()!();
    screen.unmount();
  });

  it("resynchronizes projection state after installing the subscription", async () => {
    const controller = controllerFixture();
    const current = {
      ...controller.getState(),
      sessionId: "current-session",
      transcript: [
        {
          id: "current-message",
          role: "assistant" as const,
          text: "Current projection",
          streaming: false,
        },
      ],
    };
    const resyncingController = {
      ...controller,
      getState: () => current,
    } as StandaloneSessionController;
    const screen = render(
      <InkChatApp
        controller={resyncingController}
        initialProjection={{
          ...current,
          sessionId: "stale-session",
          transcript: [],
        }}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Current projection"),
    );
    expect(screen.lastFrame()).toContain("▸ current-sess");
    screen.unmount();
  });

  it("submits the composer and exposes command completion", async () => {
    const controller = controllerFixture();
    const onSubmit = vi.fn(async () => ({ status: "done" }));
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("/he");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("/help · Show TUI shortcuts"),
    );
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("/help"));
    await vi.waitFor(() => expect(screen.lastFrame()).toContain("done"));
    screen.unmount();
  });

  it("submits unmatched command text instead of trapping Enter in the picker", async () => {
    const controller = controllerFixture();
    const onSubmit = vi.fn(async () => undefined);
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("/unknown");
    await vi.waitFor(() => expect(screen.lastFrame()).toContain("No matches"));
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("/unknown"));
    screen.unmount();
  });

  it("loads project files into attachment chips and submits their paths", async () => {
    const controller = controllerFixture();
    const onSubmit = vi.fn(async () => undefined);
    const loadFileSuggestions = vi.fn(async () => [
      {
        id: "src/index.ts",
        label: "src/index.ts",
        detail: "project file",
        insertText: "src/index.ts",
      },
    ]);
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={loadFileSuggestions}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("Review @ind");
    await vi.waitFor(() =>
      expect(loadFileSuggestions).toHaveBeenCalledWith("ind"),
    );
    await vi.waitFor(
      () => expect(screen.lastFrame()).toContain("src/index.ts · project file"),
      { timeout: 5_000 },
    );
    screen.stdin.write("\r");
    await nextInputDispatch();
    expect(stripAnsi(screen.lastFrame())).toContain("▣ src/index.ts");
    expect(stripAnsi(screen.lastFrame())).toContain("Review");
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("Review", ["src/index.ts"]),
    );
    screen.unmount();
  });

  it("sanitizes accepted file attachment chips", async () => {
    const controller = controllerFixture();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => [
          {
            id: "unsafe",
            label: "unsafe\u001b[2J\u202e",
            detail: "project file",
            insertText: "src/unsafe.ts",
          },
        ]}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("Review @unsafe");
    await vi.waitFor(
      () => expect(screen.lastFrame()).toContain("project file"),
      { timeout: 5_000 },
    );
    screen.stdin.write("\r");
    await nextInputDispatch();
    expect(stripAnsi(screen.lastFrame())).toContain("▣ unsafe␛[2J�");
    expect(screen.lastFrame()).not.toContain("\u001b[2J");
    expect(screen.lastFrame()).not.toContain("\u202e");
    screen.unmount();
  });

  it("sanitizes typed control input before echoing it", async () => {
    const controller = controllerFixture();
    let presentControl:
      | ((
          request: import("./controlTypes.js").TuiControlRequest,
        ) => Promise<import("./controlTypes.js").TuiControlResponse>)
      | undefined;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
        registerControlPresenter={(present) => {
          presentControl = present;
        }}
      />,
    );

    await vi.waitFor(() => expect(presentControl).toBeDefined());
    void presentControl!({
      id: "unsafe-input",
      kind: "question",
      title: "Agent question",
      body: ["Answer"],
      input: { placeholder: "Type answer" },
    });
    await vi.waitFor(() => expect(screen.lastFrame()).toContain("Type answer"));
    screen.stdin.write("safe\u202etext");
    await nextInputDispatch();

    expect(screen.lastFrame()).toContain("safe�text");
    expect(screen.lastFrame()).not.toContain("\u202e");
    screen.unmount();
  });

  it("reuses image bytes across resizes but not replacements or remounts", () => {
    const image = (base64: string, width: number) => (
      <AttachmentBlock
        attachment={{ kind: "image", name: "photo.png", base64 }}
        width={width}
      />
    );
    const screen = renderInk(image("YQ==", 40));
    const first = picture.mock.lastCall![0].src;
    expect(first.toString()).toBe("a");

    screen.rerender(image("YQ==", 20));
    expect(picture.mock.lastCall![0].width).toBe(20);
    expect(picture.mock.lastCall![0].src).toBe(first);

    screen.rerender(image("Yg==", 20));
    const replacement = picture.mock.lastCall![0].src;
    expect(replacement.toString()).toBe("b");

    screen.rerender(<></>);
    screen.rerender(image("Yg==", 20));
    expect(picture.mock.lastCall![0].src).not.toBe(replacement);
    screen.unmount();
  });

  it("renders attached file names in the transcript", () => {
    const baseController = controllerFixture();
    const projection = {
      ...baseController.getState(),
      transcript: [
        {
          id: "attachment-message",
          role: "user" as const,
          text: "Review this",
          streaming: false,
          attachments: [
            { name: "docs/spec.pdf", kind: "document" as const },
            { name: "assets/screenshot.png", kind: "image" as const },
          ],
        },
      ],
    };
    const controller = {
      ...baseController,
      getState: () => projection,
    } as StandaloneSessionController;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(screen.lastFrame()).toContain("▤ docs/spec.pdf");
    expect(screen.lastFrame()).toContain("▣ assets/screenshot.png");
    screen.unmount();
  });

  it("sanitizes terminal control sequences in transcript content", () => {
    const controller = controllerFixture();
    const projection = {
      ...controller.getState(),
      transcript: [
        {
          id: "unsafe",
          role: "assistant" as const,
          text: "safe\u001b[2Jstill safe",
          streaming: false,
        },
      ],
    };
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(screen.lastFrame()).toContain("safe␛[2Jstill safe");
    expect(screen.lastFrame()).not.toContain("\u001b[2J");
    screen.unmount();
  });

  it("neutralizes C1 and bidirectional terminal control characters", () => {
    const controller = controllerFixture();
    const projection = {
      ...controller.getState(),
      transcript: [
        {
          id: "unsafe-unicode",
          role: "assistant" as const,
          text: "before\u009b2J\u061c\u200e\u200fmiddle\u202eevil\u2066after",
          streaming: false,
        },
      ],
    };
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    expect(screen.lastFrame()).toContain("before�2J���middle�evil�after");
    for (const unsafe of [
      "\u009b",
      "\u061c",
      "\u200e",
      "\u200f",
      "\u202e",
      "\u2066",
    ]) {
      expect(screen.lastFrame()).not.toContain(unsafe);
    }
    screen.unmount();
  });

  it("edits at the cursor and inserts bracketed paste without losing multiline text", async () => {
    const controller = controllerFixture();
    const onSubmit = vi.fn(async () => undefined);
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await screen.composerReady();
    screen.stdin.write("ac");
    await nextInputDispatch();
    screen.stdin.write("\u001b[D");
    await nextInputDispatch();
    screen.stdin.write("\u001b[200~b\u001b[201~");
    await nextInputDispatch();
    screen.stdin.write("\u001b\r");
    await nextInputDispatch();
    screen.stdin.write("d");
    await nextInputDispatch();
    screen.stdin.write("\r");

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("ab\ndc"));
    screen.unmount();
  });

  it("keeps large bracketed paste and Unicode text intact", async () => {
    const controller = controllerFixture();
    const onSubmit = vi.fn(async () => undefined);
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    const paste = `${"🙂漢字 café\n".repeat(600)}final line`;

    await screen.composerReady();
    screen.stdin.write(`\u001b[200~${paste}\u001b[201~`);
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("🙂漢字 café"),
    );

    const rawFrame = screen.lastFrame() ?? "";
    expect(rawFrame).not.toContain("\u001b[200~");
    expect(rawFrame).not.toContain("\u001b[201~");
    screen.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(paste));
    screen.unmount();
  });

  it("applies repeated external status values when their revision advances", async () => {
    const controller = controllerFixture();
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        externalStatus="Repeated failure"
        externalStatusRevision={1}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );

    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Repeated failure"),
    );
    screen.stdin.write("prompt");
    await nextInputDispatch();
    screen.stdin.write("\r");
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Repeated failure"),
    );
    screen.rerender(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        externalStatus="Repeated failure"
        externalStatusRevision={2}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    await vi.waitFor(() =>
      expect(screen.lastFrame()).toContain("Repeated failure"),
    );
    screen.unmount();
  });

  it("cancels a running turn on Ctrl+C without exiting", async () => {
    const controller = controllerFixture();
    const runningController = {
      ...controller,
      getState: () => ({ ...controller.getState(), phase: "running" as const }),
    } as StandaloneSessionController;
    const onExit = vi.fn();
    const screen = render(
      <InkChatApp
        controller={runningController}
        initialProjection={runningController.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={onExit}
        onError={() => undefined}
      />,
    );

    await nextInputDispatch();
    screen.stdin.write("\u0003");
    await nextInputDispatch();
    expect(runningController.cancel).toHaveBeenCalledWith("Cancelled from TUI");
    expect(onExit).not.toHaveBeenCalled();
    screen.unmount();
  });

  it("lets a turn take only the leading plain-text queued messages", () => {
    const plain = (id: number, text: string) => ({
      id,
      text,
      attachmentPaths: [] as string[],
    });
    expect(
      takeInterjectableSubmissions([
        plain(1, "use blue"),
        plain(2, "and the footer"),
        plain(3, "/model"),
        plain(4, "later"),
      ]).map((item) => item.id),
    ).toEqual([1, 2]);
    expect(
      takeInterjectableSubmissions([
        { id: 1, text: "see this", attachmentPaths: ["a.png"] },
        plain(2, "after it"),
      ]),
    ).toEqual([]);
  });

  it("shows ^n continue while a final card's continue action is ready", () => {
    const base = controllerFixture();
    const card = {
      id: "final-1",
      role: "assistant" as const,
      text: "Built it.",
      streaming: false,
      finalStatus: {
        status: "completed" as const,
        source: "tool" as const,
        summary: "Built it.",
        continueAction: { label: "Ship", prompt: "Ship the build" },
      },
    };
    const projection = {
      ...base.getState(),
      phase: "idle" as const,
      transcript: [...base.getState().transcript, card],
    };
    const controller = {
      ...base,
      getState: () => projection,
    } as StandaloneSessionController;
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={projection}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    expect(stripAnsi(screen.lastFrame())).toContain("^n continue");
    screen.unmount();

    const plain = { ...projection, transcript: base.getState().transcript };
    const without = render(
      <InkChatApp
        controller={
          { ...base, getState: () => plain } as StandaloneSessionController
        }
        initialProjection={plain}
        loadFileSuggestions={async () => []}
        onSubmit={async () => undefined}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    expect(stripAnsi(without.lastFrame())).not.toContain("^n continue");
    without.unmount();
  });

  it("passes a message sent mid-turn into the running turn, as VS Code does", async () => {
    // Real controller and TUI; only the workspace host is faked.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const admitted: (readonly AgentTurnInterjection[])[] = [];
    const event = (value: object, sequence: number) =>
      ({
        schemaVersion: 1,
        sessionId: "session-1",
        turnId: "turn-1",
        sequence,
        emittedAt: sequence,
        ...value,
      }) as AgentTurnEvent;
    const host = {
      project: { root: "/project", id: "project-1" },
      listCommands: () => [],
      listBackgroundAgents: () => [],
      listBackgroundApprovals: () => [],
      readSessionInteractions: () => ({ todos: [] }),
      readMcpConfiguration: async () => undefined,
      listSessions: async () => [],
      listModes: async () => [],
      createSession: async () => ({ sessionId: "session-1" }),
      runTurn: vi.fn(
        async (
          _sessionId: string,
          text: string,
          options?: {
            readonly onEvent?: (event: AgentTurnEvent) => void;
            readonly takeInterjections?: () => readonly AgentTurnInterjection[];
          },
        ) => {
          options?.onEvent?.(event({ type: "turn.started" }, 0));
          if (text === "first") {
            await gate;
            const taken = options?.takeInterjections?.() ?? [];
            admitted.push(taken);
            for (const [index, message] of taken.entries()) {
              options?.onEvent?.(
                event(
                  {
                    type: "user.interjected",
                    interjectionId: message.id,
                    text: message.text,
                  },
                  index + 1,
                ),
              );
            }
          }
          return {
            status: "completed",
            sessionId: "session-1",
            turnId: "turn-1",
            sessionRevision: "2",
            execution: {} as never,
            provenance: {} as never,
            text: "done",
            stopReason: undefined,
            usage: undefined,
          };
        },
      ),
    } as unknown as WorkspaceHost;
    const controller = createStandaloneSessionController({ host });
    await controller.initialize();
    const onSubmit = vi.fn(async (text: string) => {
      if (!text.startsWith("/")) await controller.submit(text);
    });
    const screen = render(
      <InkChatApp
        controller={controller}
        initialProjection={controller.getState()}
        loadFileSuggestions={async () => []}
        onSubmit={onSubmit}
        onExit={() => undefined}
        onError={() => undefined}
      />,
    );
    await screen.composerReady();
    for (const text of ["first", "second", "/help"]) {
      screen.stdin.write(text);
      await nextInputDispatch();
      screen.stdin.write("\r");
      await nextInputDispatch();
    }
    await vi.waitFor(() =>
      expect(stripAnsi(screen.lastFrame())).toContain("2 queued"),
    );
    release();
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    // "second" went into the running turn; the slash command waited.
    expect(admitted).toEqual([
      [{ id: expect.stringMatching(/^queued-/u), text: "second" }],
    ]);
    expect(onSubmit.mock.calls.map(([text]) => text)).toEqual([
      "first",
      "/help",
    ]);
    expect(host.runTurn).toHaveBeenCalledTimes(1);
    expect(
      controller
        .getState()
        .transcript.filter((message) => message.role === "user")
        .map((message) => message.text),
    ).toEqual(["first", "second"]);
    screen.unmount();
  });
});

function nextInputDispatch(): Promise<void> {
  // Ink 8 commits input and autofocus concurrently, after a single immediate.
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function stripAnsi(value: string | undefined): string {
  let result = value ?? "";
  for (;;) {
    const escape = result.indexOf("\u001b[");
    if (escape < 0) return result;
    let end = escape + 2;
    while (end < result.length && !/[A-Za-z]/u.test(result[end] ?? ""))
      end += 1;
    result = `${result.slice(0, escape)}${result.slice(Math.min(result.length, end + 1))}`;
  }
}
