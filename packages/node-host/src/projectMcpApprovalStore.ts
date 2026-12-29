import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const SCHEMA_VERSION = 1;
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_RECORDS = 5_000;
const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 30_000;

export type ProjectMcpDecision = "approved" | "ignored";

export interface ProjectMcpDecisionRecord {
  readonly root: string;
  readonly name: string;
  /** Changes on every mutation, so an outstanding review can detect staleness. */
  readonly revision: string;
  readonly updatedAt: number;
  readonly fingerprint?: string;
  readonly decision?: ProjectMcpDecision;
  /** Unique to one approval. Never reused, even for identical content. */
  readonly grantId?: string;
  /** The definition changed after a decision, so the UI can explain the reset. */
  readonly changed?: boolean;
}

interface StoreDocument {
  readonly schemaVersion: 1;
  readonly records: Record<string, ProjectMcpDecisionRecord>;
}

/**
 * Machine-local decisions about servers declared by a project's `.mcp.json`.
 * Kept outside every project: a repository must not be able to approve itself.
 * Each host owns its own file, so one host's approval never starts a server in
 * another. Unreadable or invalid content throws, which callers treat as "no
 * approval".
 */
export class ProjectMcpApprovalStore {
  private readonly lockPath: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly filePath: string) {
    this.lockPath = `${filePath}.lock`;
  }

  async read(): Promise<ReadonlyMap<string, ProjectMcpDecisionRecord>> {
    return new Map(Object.entries((await this.readDocument()).records));
  }

  /**
   * Throws when decisions cannot be saved. An approval that could not later be
   * withdrawn must not be honoured.
   */
  async assertWritable(): Promise<void> {
    await fs.access(path.dirname(this.filePath), constants.W_OK);
  }

  /** Record a decision only if nothing changed since the user was shown it. */
  decide(input: {
    readonly key: string;
    readonly root: string;
    readonly name: string;
    readonly fingerprint: string;
    readonly decision: ProjectMcpDecision;
    readonly expectedRevision: string | undefined;
    /**
     * Rechecks the reviewed definition while the store is locked, because
     * waiting for the lock leaves time for it to change. Must not write here.
     */
    readonly isCurrent: () => Promise<boolean>;
  }): Promise<ProjectMcpDecisionRecord | undefined> {
    return this.mutate(async (records) => {
      if (
        records.get(input.key)?.revision !== input.expectedRevision ||
        !(await input.isCurrent())
      )
        return undefined;
      const record: ProjectMcpDecisionRecord = {
        root: input.root,
        name: input.name,
        revision: randomUUID(),
        updatedAt: Date.now(),
        fingerprint: input.fingerprint,
        decision: input.decision,
        ...(input.decision === "approved" ? { grantId: randomUUID() } : {}),
      };
      records.set(input.key, record);
      return record;
    });
  }

  /**
   * Withdraw decisions, keeping a marker so earlier reviews stay invalid. A
   * record another process has since replaced is left alone.
   */
  clear(
    targets: readonly {
      readonly key: string;
      readonly revision: string;
      readonly changed?: boolean;
    }[],
  ): Promise<void> {
    if (targets.length === 0) return Promise.resolve();
    return this.mutate((records) => {
      for (const target of targets) {
        const current = records.get(target.key);
        if (!current?.decision || current.revision !== target.revision)
          continue;
        records.set(target.key, {
          root: current.root,
          name: current.name,
          revision: randomUUID(),
          updatedAt: Date.now(),
          ...(target.changed ? { changed: true } : {}),
        });
      }
    });
  }

  private mutate<T>(
    operation: (
      records: Map<string, ProjectMcpDecisionRecord>,
    ) => T | Promise<T>,
  ): Promise<T> {
    const run = async () => {
      await fs.mkdir(path.dirname(this.filePath), {
        recursive: true,
        mode: 0o700,
      });
      return this.withLock(async () => {
        const records = new Map(
          Object.entries((await this.readDocument()).records),
        );
        const before = JSON.stringify([...records]);
        const result = await operation(records);
        if (JSON.stringify([...records]) !== before) await this.write(records);
        return result;
      });
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readDocument(): Promise<StoreDocument> {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(
        this.filePath,
        constants.O_RDONLY |
          (constants.O_NOFOLLOW ?? 0) |
          (constants.O_NONBLOCK ?? 0),
      );
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_STORE_BYTES)
        throw invalidStore();
      return parseDocument(await handle.readFile("utf8"));
    } catch (error) {
      if (errorCode(error) === "ENOENT")
        return { schemaVersion: SCHEMA_VERSION, records: {} };
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async write(
    records: Map<string, ProjectMcpDecisionRecord>,
  ): Promise<void> {
    const kept = [...records]
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_RECORDS);
    const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(
          `${JSON.stringify(
            {
              schemaVersion: SCHEMA_VERSION,
              records: Object.fromEntries(kept),
            } satisfies StoreDocument,
            null,
            2,
          )}\n`,
          "utf8",
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, this.filePath);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        await fs.mkdir(this.lockPath, { mode: 0o700 });
        break;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        const stat = await fs.stat(this.lockPath).catch(() => undefined);
        if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          await fs.rm(this.lockPath, { recursive: true, force: true });
          continue;
        }
        if (Date.now() >= deadline)
          throw new Error("project_mcp_approvals_lock_timeout", {
            cause: error,
          });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    try {
      return await operation();
    } finally {
      await fs.rm(this.lockPath, { recursive: true, force: true });
    }
  }
}

function parseDocument(raw: string): StoreDocument {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalidStore();
  }
  if (
    !isRecord(value) ||
    value.schemaVersion !== SCHEMA_VERSION ||
    !isRecord(value.records) ||
    !Object.values(value.records).every(isDecisionRecord)
  )
    throw invalidStore();
  return value as unknown as StoreDocument;
}

function isDecisionRecord(value: unknown): value is ProjectMcpDecisionRecord {
  if (
    !isRecord(value) ||
    typeof value.root !== "string" ||
    typeof value.name !== "string" ||
    typeof value.revision !== "string" ||
    typeof value.updatedAt !== "number"
  )
    return false;
  if (value.decision === undefined) return value.grantId === undefined;
  return (
    typeof value.fingerprint === "string" &&
    (value.decision === "approved"
      ? typeof value.grantId === "string" && value.grantId.length > 0
      : value.decision === "ignored" && value.grantId === undefined)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidStore(): Error {
  return new Error("project_mcp_approvals_invalid");
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
