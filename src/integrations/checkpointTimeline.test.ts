import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CancellationToken,
  TextDocumentContentProvider,
  Uri,
} from "vscode";
import { registerCheckpointTimelineProvider } from "./checkpointTimeline.js";

const mocks = vi.hoisted(() => ({
  registerTimelineProvider: vi.fn(),
  registerTextDocumentContentProvider: vi.fn(),
  registerCommand: vi.fn(),
  event: vi.fn(),
  fire: vi.fn(),
  dispose: vi.fn(),
  version: "1.145.0",
}));
vi.mock("vscode", () => ({
  get version() {
    return mocks.version;
  },
  workspace: {
    isTrusted: true,
    registerTimelineProvider: mocks.registerTimelineProvider,
    registerTextDocumentContentProvider:
      mocks.registerTextDocumentContentProvider,
  },
  commands: { registerCommand: mocks.registerCommand },
  Disposable: {
    from: (...items: Array<{ dispose(): void }>) => ({
      dispose: () => items.forEach((item) => item.dispose()),
    }),
  },
  EventEmitter: class {
    event = mocks.event;
    fire = mocks.fire;
    dispose = vi.fn();
  },
  TimelineItem: class {
    constructor(
      public label: string,
      public timestamp: number,
    ) {}
  },
}));

import { workspace } from "vscode";

const mutableWorkspace = workspace as unknown as {
  isTrusted: boolean;
  registerTimelineProvider?: typeof mocks.registerTimelineProvider;
};

function uri(path: string, scheme = "file", query = ""): Uri {
  return {
    path,
    fsPath: path,
    scheme,
    query,
    authority: "",
    fragment: "",
    with: (updates: { scheme?: string; query?: string }) =>
      uri(path, updates.scheme ?? scheme, updates.query ?? query),
    toString: () => `${scheme}://${path}${query ? `?${query}` : ""}`,
  } as unknown as Uri;
}

function cancellation() {
  let cancel = () => {};
  const token: CancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested(listener) {
      cancel = () => listener(undefined);
      return { dispose: vi.fn() };
    },
  };
  return { token, cancel: () => cancel() };
}

function fixture() {
  const snapshot = { read: vi.fn(async () => "  first line\n\n") };
  const candidate = {
    id: "session:checkpoint",
    sessionId: "session",
    timestamp: 123,
    turnIndex: 3,
    revision: "01234567",
    isCurrent: vi.fn(() => true),
    snapshot,
  };
  const stale = {
    ...candidate,
    id: "stale",
    isCurrent: vi.fn(() => false),
  };
  const source = {
    getCheckpointTimelineEntries: vi.fn(
      async (_uri: string, _path: string, _signal: AbortSignal) => [
        candidate,
        stale,
      ],
    ),
    onDidChangeCheckpointTimeline: vi.fn((_listener: () => void) => ({
      dispose: mocks.dispose,
    })),
  };
  return { source, snapshot, candidate };
}

function registered() {
  const [id, label, scheme, timeline] =
    mocks.registerTimelineProvider.mock.calls[0];
  const [contentScheme, content] = mocks.registerTextDocumentContentProvider
    .mock.calls[0] as [string, TextDocumentContentProvider];
  return { id, label, scheme, timeline, contentScheme, content };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.version = "1.145.0";
  mutableWorkspace.isTrusted = true;
  mutableWorkspace.registerTimelineProvider = mocks.registerTimelineProvider;
  mocks.registerTimelineProvider.mockReturnValue({ dispose: mocks.dispose });
  mocks.registerTextDocumentContentProvider.mockReturnValue({
    dispose: mocks.dispose,
  });
  mocks.registerCommand.mockReturnValue({ dispose: mocks.dispose });
});

describe("checkpoint Timeline", () => {
  it("does not call the old proposed API even when its names are present", () => {
    mocks.version = "1.140.0";
    expect(
      registerCheckpointTimelineProvider(fixture().source),
    ).toBeUndefined();
    expect(mocks.registerTimelineProvider).not.toHaveBeenCalled();
    expect(mocks.registerTextDocumentContentProvider).not.toHaveBeenCalled();
  });

  it("does not register anything on VS Code without the finalized API", () => {
    delete mutableWorkspace.registerTimelineProvider;
    const { source } = fixture();
    expect(registerCheckpointTimelineProvider(source)).toBeUndefined();
    expect(mocks.registerTextDocumentContentProvider).not.toHaveBeenCalled();
    expect(source.onDidChangeCheckpointTimeline).not.toHaveBeenCalled();
  });

  it("registers the stable file API, issues comparable read-only snapshots, and opens the owning session", async () => {
    const { source, snapshot, candidate } = fixture();
    const openSession = vi.fn(async () => {});
    const disposable = registerCheckpointTimelineProvider(source, openSession);
    const { id, label, scheme, timeline, contentScheme, content } =
      registered();
    expect([id, label, scheme]).toEqual([
      "agentlink.checkpoints",
      "AgentLink Checkpoints",
      "file",
    ]);
    expect(contentScheme).toBe("agentlink-checkpoint");
    const file = uri("/repo/file #1.ts");
    const { token } = cancellation();
    const { items } = await timeline.provideTimeline(
      file,
      { limit: 10 },
      token,
    );
    expect(source.getCheckpointTimelineEntries).toHaveBeenCalledExactlyOnceWith(
      file.toString(),
      file.fsPath,
      expect.any(AbortSignal),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: candidate.id,
      label: "Checkpoint · Turn 3",
      timestamp: 123,
      resourceUri: { scheme: contentScheme, path: file.path },
    });
    expect(snapshot.read).not.toHaveBeenCalled();
    expect(
      await content.provideTextDocumentContent(items[0].resourceUri, token),
    ).toBe("  first line\n\n");
    expect(
      await content.provideTextDocumentContent(
        uri("/elsewhere.ts", contentScheme, items[0].resourceUri.query),
        token,
      ),
    ).toBeUndefined();
    expect(snapshot.read).toHaveBeenCalledOnce();

    const [command, handler] = mocks.registerCommand.mock.calls[0];
    expect(items[0].command.command).toBe(command);
    await handler("forged snapshot");
    await handler(...items[0].command.arguments);
    expect(openSession).toHaveBeenCalledExactlyOnceWith(candidate.sessionId);

    candidate.isCurrent.mockReturnValue(false);
    expect(
      await content.provideTextDocumentContent(items[0].resourceUri, token),
    ).toBeUndefined();
    await handler(...items[0].command.arguments);
    expect(openSession).toHaveBeenCalledOnce();
    expect(snapshot.read).toHaveBeenCalledOnce();
    const [notify] = source.onDidChangeCheckpointTimeline.mock.calls[0];
    expect(timeline.onDidChangeTimeline).toBe(mocks.event);
    notify();
    expect(mocks.fire).toHaveBeenCalledWith(undefined);
    disposable?.dispose();
    expect(mocks.dispose).toHaveBeenCalledTimes(4);
  });

  it("rejects non-file, untrusted, or already-cancelled requests before looking up a checkpoint", async () => {
    const { source } = fixture();
    registerCheckpointTimelineProvider(source);
    const { timeline } = registered();
    const { token } = cancellation();
    const file = uri("/repo/file.ts");
    expect(
      await timeline.provideTimeline(uri(file.path, "untitled"), {}, token),
    ).toBeUndefined();
    expect(
      await timeline.provideTimeline(
        file,
        {},
        { ...token, isCancellationRequested: true },
      ),
    ).toBeUndefined();
    mutableWorkspace.isTrusted = false;
    expect(await timeline.provideTimeline(file, {}, token)).toBeUndefined();
    expect(source.getCheckpointTimelineEntries).not.toHaveBeenCalled();
    expect(mocks.registerCommand).not.toHaveBeenCalled();
  });

  it("cancels a running lookup without publishing a partial result", async () => {
    const { source, candidate } = fixture();
    const request = cancellation();
    source.getCheckpointTimelineEntries.mockImplementationOnce(
      async (_uri, _path, signal) => {
        request.cancel();
        expect(signal.aborted).toBe(true);
        return [candidate];
      },
    );
    registerCheckpointTimelineProvider(source);
    const { timeline } = registered();
    expect(
      await timeline.provideTimeline(uri("/repo/file.ts"), {}, request.token),
    ).toBeUndefined();
    expect(candidate.isCurrent).not.toHaveBeenCalled();
  });
});
