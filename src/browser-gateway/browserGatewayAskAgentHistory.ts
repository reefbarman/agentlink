import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import type {
  BrowserGatewayAskAgentHistorySnapshot,
  BrowserGatewayAskAgentPersistedSession,
  BrowserGatewayAskAgentPrivateModelHistory,
  BrowserGatewayAskAgentQueuedMessage,
} from "./browserGatewayAskAgentSessionStore.js";

import { CORE_WEB_ACCESS_DEFAULT_MAX_REPLAY_BYTES_PER_TURN } from "../core/webAccess.js";
import type { CoreModelMessage } from "@agentlink/core/model-runtime";
import { writeTextFileAtomic } from "./atomicFile.js";

const HISTORY_DIR = path.join(os.homedir(), ".agentlink");
const HISTORY_PATH = path.join(
  HISTORY_DIR,
  "browser-gateway-ask-agent-history.json",
);
const HISTORY_INDEX_SCHEMA_VERSION = 2;

interface AskAgentHistoryIndexEntry {
  id: string;
  file: string;
  title: string;
  createdAt: number;
  lastActiveAt: number;
}

interface AskAgentHistoryIndexFile {
  schemaVersion: typeof HISTORY_INDEX_SCHEMA_VERSION;
  activeSessionId?: string;
  sessions: AskAgentHistoryIndexEntry[];
}

function defaultSessionsDir(indexFilePath: string): string {
  const dir = path.dirname(indexFilePath);
  const ext = path.extname(indexFilePath);
  const base = path.basename(indexFilePath, ext);
  return path.join(dir, `${base}.sessions`);
}

function sessionFileName(sessionId: string): string {
  return `${createHash("sha256").update(sessionId).digest("hex")}.json`;
}

function isSafeSessionFileName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    path.basename(value) === value &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

function hashContent(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function serializeSession(
  session: BrowserGatewayAskAgentPersistedSession,
): string {
  return JSON.stringify(session) + "\n";
}

function buildIndexFile(
  snapshot: BrowserGatewayAskAgentHistorySnapshot,
): AskAgentHistoryIndexFile {
  return {
    schemaVersion: HISTORY_INDEX_SCHEMA_VERSION,
    ...(snapshot.activeSessionId
      ? { activeSessionId: snapshot.activeSessionId }
      : {}),
    sessions: snapshot.sessions.map((session) => ({
      id: session.id,
      file: sessionFileName(session.id),
      title: session.title,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
    })),
  };
}

function serializeIndexFile(index: AskAgentHistoryIndexFile): string {
  return JSON.stringify(index, null, 2) + "\n";
}

function isV2IndexFile(value: unknown): value is AskAgentHistoryIndexFile {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { schemaVersion?: unknown }).schemaVersion ===
      HISTORY_INDEX_SCHEMA_VERSION &&
    Array.isArray((value as { sessions?: unknown }).sessions),
  );
}

function normalizePrivateModelHistory(
  value: unknown,
): BrowserGatewayAskAgentPrivateModelHistory | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const candidate = value as {
    schemaVersion?: unknown;
    assistantTurns?: unknown;
  };
  if (
    candidate.schemaVersion !== 1 ||
    !Array.isArray(candidate.assistantTurns)
  ) {
    return undefined;
  }
  const assistantTurns = candidate.assistantTurns.flatMap((turn) => {
    if (!turn || typeof turn !== "object" || Array.isArray(turn)) return [];
    const item = turn as { messageId?: unknown; messages?: unknown };
    const messageId =
      typeof item.messageId === "string" ? item.messageId.trim() : "";
    if (
      !messageId ||
      !Array.isArray(item.messages) ||
      item.messages.length === 0 ||
      !item.messages.every(isCoreModelMessage)
    ) {
      return [];
    }
    const messages = item.messages;
    const replayBytes = messages.reduce((total, message) => {
      if (!message.providerReplay) return total;
      return total + message.providerReplay.serializedBytes;
    }, 0);
    if (replayBytes > CORE_WEB_ACCESS_DEFAULT_MAX_REPLAY_BYTES_PER_TURN)
      return [];
    return [{ messageId, messages }];
  });
  return assistantTurns.length > 0
    ? { schemaVersion: 1, assistantTurns }
    : undefined;
}

function isCoreModelMessage(value: unknown): value is CoreModelMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const message = value as Partial<CoreModelMessage>;
  if (message.role !== "user" && message.role !== "assistant") return false;
  if (typeof message.content !== "string" && !Array.isArray(message.content)) {
    return false;
  }
  const replay = message.providerReplay;
  if (!replay) return true;
  return (
    typeof replay.providerId === "string" &&
    Number.isInteger(replay.codecVersion) &&
    replay.codecVersion > 0 &&
    Number.isInteger(replay.serializedBytes) &&
    replay.serializedBytes >= 0 &&
    replay.serializedBytes <= CORE_WEB_ACCESS_DEFAULT_MAX_REPLAY_BYTES_PER_TURN
  );
}

function normalizeQueuedMessages(
  value: unknown,
): BrowserGatewayAskAgentQueuedMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const messages = value.slice(0, 16).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const text = typeof item.text === "string" ? item.text : "";
    if (!id || !text.trim()) return [];
    const media = (key: "images" | "documents") =>
      Array.isArray(item[key])
        ? item[key].flatMap((candidate) => {
            if (!candidate || typeof candidate !== "object") return [];
            const value = candidate as Record<string, unknown>;
            return typeof value.name === "string" &&
              typeof value.mimeType === "string" &&
              typeof value.base64 === "string"
              ? [
                  {
                    name: value.name,
                    mimeType: value.mimeType,
                    base64: value.base64,
                  },
                ]
              : [];
          })
        : [];
    const images = media("images");
    const documents = media("documents");
    return [
      {
        id,
        text,
        ...(images.length > 0 ? { images } : {}),
        ...(documents.length > 0 ? { documents } : {}),
        ...(typeof item.instanceId === "string" && item.instanceId.trim()
          ? { instanceId: item.instanceId.trim() }
          : {}),
        source: "browser" as const,
      },
    ];
  });
  return messages.length > 0 ? messages : undefined;
}

function normalizePersistedSession(
  session: unknown,
): BrowserGatewayAskAgentPersistedSession | null {
  if (!session || typeof session !== "object" || Array.isArray(session)) {
    return null;
  }
  const item = session as {
    id?: unknown;
    title?: unknown;
    createdAt?: unknown;
    lastActiveAt?: unknown;
    messages?: unknown;
    nextMessageSequence?: unknown;
    queuedMessages?: unknown;
    generateImageApproved?: unknown;
    generateImageAdvancedApproved?: unknown;
    privateModelHistory?: unknown;
  };
  const id = typeof item.id === "string" ? item.id.trim() : "";
  if (!id) return null;
  const title =
    typeof item.title === "string" && item.title.trim()
      ? item.title.trim()
      : "Ask Agent";
  const createdAt =
    typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
      ? item.createdAt
      : Date.now();
  const lastActiveAt =
    typeof item.lastActiveAt === "number" && Number.isFinite(item.lastActiveAt)
      ? item.lastActiveAt
      : createdAt;
  const messages = Array.isArray(item.messages) ? item.messages : [];
  const nextMessageSequence =
    typeof item.nextMessageSequence === "number" &&
    Number.isInteger(item.nextMessageSequence) &&
    item.nextMessageSequence > 0
      ? item.nextMessageSequence
      : messages.length + 1;
  const privateModelHistory = normalizePrivateModelHistory(
    item.privateModelHistory,
  );
  const queuedMessages = normalizeQueuedMessages(item.queuedMessages);
  return {
    id,
    title,
    createdAt,
    lastActiveAt,
    messages,
    nextMessageSequence,
    ...(queuedMessages ? { queuedMessages } : {}),
    ...(item.generateImageApproved === true
      ? { generateImageApproved: true }
      : {}),
    ...(item.generateImageAdvancedApproved === true
      ? { generateImageAdvancedApproved: true }
      : {}),
    ...(privateModelHistory ? { privateModelHistory } : {}),
  };
}

function normalizeHistorySnapshot(
  value: unknown,
): BrowserGatewayAskAgentHistorySnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { sessions: [] };
  }
  const candidate = value as {
    activeSessionId?: unknown;
    sessions?: unknown;
  };
  const seenIds = new Set<string>();
  const sessions = Array.isArray(candidate.sessions)
    ? candidate.sessions
        .map(normalizePersistedSession)
        .filter(
          (session): session is BrowserGatewayAskAgentPersistedSession => {
            if (!session || seenIds.has(session.id)) return false;
            seenIds.add(session.id);
            return true;
          },
        )
    : [];
  const activeSessionId =
    typeof candidate.activeSessionId === "string" &&
    sessions.some((session) => session.id === candidate.activeSessionId)
      ? candidate.activeSessionId
      : sessions[0]?.id;
  return {
    ...(activeSessionId ? { activeSessionId } : {}),
    sessions,
  };
}

async function unlinkIfPresent(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      throw error;
    }
  }
}

export interface BrowserGatewayAskAgentHistoryStoreOptions {
  filePath?: string;
  sessionsDir?: string;
}

export function getBrowserGatewayAskAgentHistoryPath(): string {
  return HISTORY_PATH;
}

export class BrowserGatewayAskAgentHistoryStore {
  private readonly filePath: string;
  private readonly sessionsDir: string;
  private readonly writtenSessionHashes = new Map<string, string>();
  private lastIndexHash: string | null = null;
  private orphansPruned = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: BrowserGatewayAskAgentHistoryStoreOptions = {}) {
    this.filePath = options.filePath ?? HISTORY_PATH;
    this.sessionsDir = options.sessionsDir ?? defaultSessionsDir(this.filePath);
  }

  getPath(): string {
    return this.filePath;
  }

  getSessionsDir(): string {
    return this.sessionsDir;
  }

  async read(): Promise<BrowserGatewayAskAgentHistorySnapshot> {
    await this.pending.catch(() => undefined);
    let rawIndex: string;
    let parsed: unknown;
    try {
      rawIndex = await fs.readFile(this.filePath, "utf-8");
      parsed = JSON.parse(rawIndex) as unknown;
    } catch {
      return { sessions: [] };
    }

    if (!isV2IndexFile(parsed)) {
      this.writtenSessionHashes.clear();
      this.lastIndexHash = null;
      return normalizeHistorySnapshot(parsed);
    }

    const seenIds = new Set<string>();
    const entries = parsed.sessions.filter(
      (entry): entry is AskAgentHistoryIndexEntry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          return false;
        }
        const id =
          typeof (entry as { id?: unknown }).id === "string"
            ? (entry as { id: string }).id.trim()
            : "";
        if (!id || seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
      },
    );

    const loaded = await Promise.all(
      entries.map(async (entry) => {
        const id = entry.id.trim();
        const file = isSafeSessionFileName(entry.file)
          ? entry.file
          : sessionFileName(id);
        const sessionPath = path.join(this.sessionsDir, file);
        try {
          const rawSession = await fs.readFile(sessionPath, "utf-8");
          const session = normalizePersistedSession(
            JSON.parse(rawSession) as unknown,
          );
          if (!session || session.id !== id) return null;
          const expectedFile = sessionFileName(session.id);
          const normalizedRaw = serializeSession(session);
          return {
            session,
            exactHash:
              file === expectedFile && rawSession === normalizedRaw
                ? hashContent(rawSession)
                : null,
          };
        } catch {
          return null;
        }
      }),
    );

    const sessions: BrowserGatewayAskAgentPersistedSession[] = [];
    this.writtenSessionHashes.clear();
    for (const item of loaded) {
      if (!item) continue;
      sessions.push(item.session);
      if (item.exactHash) {
        this.writtenSessionHashes.set(item.session.id, item.exactHash);
      }
    }

    const activeSessionId =
      typeof parsed.activeSessionId === "string" &&
      sessions.some((session) => session.id === parsed.activeSessionId)
        ? parsed.activeSessionId
        : sessions[0]?.id;
    const snapshot: BrowserGatewayAskAgentHistorySnapshot = {
      ...(activeSessionId ? { activeSessionId } : {}),
      sessions,
    };
    const expectedIndexRaw = serializeIndexFile(buildIndexFile(snapshot));
    this.lastIndexHash =
      rawIndex === expectedIndexRaw ? hashContent(rawIndex) : null;
    return snapshot;
  }

  async write(snapshot: BrowserGatewayAskAgentHistorySnapshot): Promise<void> {
    await this.enqueue(async () => {
      const normalized = normalizeHistorySnapshot(snapshot);
      await fs.mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });

      const currentIds = new Set<string>();
      const currentFiles = new Set<string>();
      const pendingSessionWrites: Array<Promise<void>> = [];

      for (const session of normalized.sessions) {
        currentIds.add(session.id);
        const file = sessionFileName(session.id);
        currentFiles.add(file);
        const serialized = serializeSession(session);
        const contentHash = hashContent(serialized);
        if (this.writtenSessionHashes.get(session.id) === contentHash) {
          continue;
        }
        const sessionPath = path.join(this.sessionsDir, file);
        pendingSessionWrites.push(
          writeTextFileAtomic(sessionPath, serialized, { mode: 0o600 }).then(
            () => {
              this.writtenSessionHashes.set(session.id, contentHash);
            },
          ),
        );
      }

      if (pendingSessionWrites.length > 0) {
        await Promise.all(pendingSessionWrites);
      }

      const indexRaw = serializeIndexFile(buildIndexFile(normalized));
      const indexHash = hashContent(indexRaw);
      if (this.lastIndexHash !== indexHash) {
        await writeTextFileAtomic(this.filePath, indexRaw, { mode: 0o600 });
        this.lastIndexHash = indexHash;
      }

      const removedIds: string[] = [];
      for (const id of this.writtenSessionHashes.keys()) {
        if (!currentIds.has(id)) {
          removedIds.push(id);
        }
      }
      if (removedIds.length > 0) {
        await Promise.all(
          removedIds.map(async (id) => {
            await unlinkIfPresent(
              path.join(this.sessionsDir, sessionFileName(id)),
            );
            this.writtenSessionHashes.delete(id);
          }),
        );
      }

      if (!this.orphansPruned || removedIds.length > 0) {
        try {
          const entries = await fs.readdir(this.sessionsDir);
          await Promise.all(
            entries
              .filter(
                (entry) => entry.endsWith(".json") && !currentFiles.has(entry),
              )
              .map((entry) =>
                unlinkIfPresent(path.join(this.sessionsDir, entry)),
              ),
          );
          this.orphansPruned = true;
        } catch {
          // Best-effort orphan cleanup.
        }
      }
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.pending.then(task, task);
    this.pending = next.catch(() => undefined);
    return next;
  }
}
