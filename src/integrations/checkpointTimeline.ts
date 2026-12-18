import { createHash } from "node:crypto";
import * as vscode from "vscode";
import type { AgentSessionManager } from "../agent/AgentSessionManager.js";
import type { CheckpointFileSnapshot } from "../agent/CheckpointManager.js";

const SOURCE_ID = "agentlink.checkpoints";
const SNAPSHOT_SCHEME = "agentlink-checkpoint";
const OPEN_SESSION = "agentlink.checkpointTimeline.openSession";
const MAX_ISSUED_URIS = 256;

// The extension still targets VS Code 1.140. These structural types mirror the
// finalized subset used here, without advertising or opting into a proposed API.
interface TimelineItem {
  id?: string;
  resourceUri?: vscode.Uri;
  command?: vscode.Command;
}
interface TimelineProvider {
  onDidChangeTimeline: vscode.Event<vscode.Uri | vscode.Uri[] | undefined>;
  provideTimeline(
    uri: vscode.Uri,
    options: { readonly limit?: number; readonly cursor?: string },
    token: vscode.CancellationToken,
  ): Promise<{ items: TimelineItem[] } | undefined>;
}
type TimelineWorkspace = typeof vscode.workspace & {
  registerTimelineProvider?(
    id: string,
    label: string,
    scheme: string,
    provider: TimelineProvider,
  ): vscode.Disposable;
};
type CheckpointTimelineSource = Pick<
  AgentSessionManager,
  "getCheckpointTimelineEntries" | "onDidChangeCheckpointTimeline"
>;

export function registerCheckpointTimelineProvider(
  source: CheckpointTimelineSource,
  openSession?: (sessionId: string) => Promise<void> | void,
): vscode.Disposable | undefined {
  // Older hosts expose a proposed API with the same names but a different signature.
  const [major, minor] = vscode.version.split(".").map(Number);
  if (!(major > 1 || (major === 1 && minor >= 145))) return undefined;

  const workspace: TimelineWorkspace = vscode.workspace;
  const { TimelineItem } = vscode as typeof vscode & {
    TimelineItem?: new (label: string, timestamp: number) => TimelineItem;
  };
  if (
    typeof workspace.registerTimelineProvider !== "function" ||
    typeof TimelineItem !== "function"
  )
    return undefined;

  const change = new vscode.EventEmitter<
    vscode.Uri | vscode.Uri[] | undefined
  >();
  const issued = new Map<
    string,
    {
      sessionId: string;
      isCurrent: () => boolean;
      snapshot: CheckpointFileSnapshot;
    }
  >();
  let active: AbortController | undefined;
  const lookup = (key: string) => {
    const record = issued.get(key);
    return workspace.isTrusted && record?.isCurrent() ? record : undefined;
  };
  const disposables: Array<{ dispose(): unknown }> = [
    change,
    {
      dispose() {
        active?.abort();
        issued.clear();
      },
    },
  ];
  try {
    disposables.push(
      workspace.registerTextDocumentContentProvider(SNAPSHOT_SCHEME, {
        async provideTextDocumentContent(uri, token) {
          if (token.isCancellationRequested) return undefined;
          const key = uri.toString();
          const record = lookup(key);
          if (!record) return undefined;
          const controller = new AbortController();
          const cancel = token.onCancellationRequested(() =>
            controller.abort(),
          );
          try {
            const text = await record.snapshot.read(controller.signal);
            return !controller.signal.aborted && lookup(key) ? text : undefined;
          } finally {
            cancel.dispose();
          }
        },
      }),
    );
    if (openSession) {
      disposables.push(
        vscode.commands.registerCommand(OPEN_SESSION, (key: unknown) => {
          const record = typeof key === "string" ? lookup(key) : undefined;
          if (record) return openSession(record.sessionId);
        }),
      );
    }
    disposables.push(
      workspace.registerTimelineProvider(
        SOURCE_ID,
        "AgentLink Checkpoints",
        "file",
        {
          onDidChangeTimeline: change.event,
          async provideTimeline(uri, _options, token) {
            if (
              token.isCancellationRequested ||
              !workspace.isTrusted ||
              uri.scheme !== "file" ||
              uri.authority ||
              uri.query ||
              uri.fragment
            )
              return undefined;

            active?.abort();
            const controller = new AbortController();
            active = controller;
            const cancel = token.onCancellationRequested(() =>
              controller.abort(),
            );
            const items: TimelineItem[] = [];
            try {
              // The source supplies a capped window with one Git read, not paginated history.
              const candidates = await source.getCheckpointTimelineEntries(
                uri.toString(),
                uri.fsPath,
                controller.signal,
              );
              if (controller.signal.aborted) return undefined;
              for (const candidate of candidates) {
                if (!candidate.isCurrent()) continue;
                const query = createHash("sha256")
                  .update(
                    JSON.stringify([
                      uri.toString(),
                      candidate.id,
                      candidate.revision,
                    ]),
                  )
                  .digest("hex");
                const resourceUri = uri.with({
                  scheme: SNAPSHOT_SCHEME,
                  query,
                });
                const key = resourceUri.toString();
                issued.delete(key);
                issued.set(key, {
                  sessionId: candidate.sessionId,
                  isCurrent: candidate.isCurrent,
                  snapshot: candidate.snapshot,
                });
                if (issued.size > MAX_ISSUED_URIS)
                  issued.delete(issued.keys().next().value!);
                const item = new TimelineItem(
                  `Checkpoint · Turn ${candidate.turnIndex}`,
                  candidate.timestamp,
                );
                item.id = candidate.id;
                item.resourceUri = resourceUri;
                item.command = openSession
                  ? {
                      command: OPEN_SESSION,
                      title: "Open AgentLink Session",
                      arguments: [key],
                    }
                  : {
                      command: "vscode.open",
                      title: "Open Checkpoint Snapshot",
                      arguments: [resourceUri],
                    };
                items.push(item);
              }
              return { items };
            } finally {
              cancel.dispose();
              if (active === controller) active = undefined;
            }
          },
        },
      ),
    );
    disposables.push(
      source.onDidChangeCheckpointTimeline(() => {
        active?.abort();
        change.fire(undefined);
      }),
    );
    return vscode.Disposable.from(...disposables);
  } catch (error) {
    vscode.Disposable.from(...disposables).dispose();
    throw error;
  }
}
