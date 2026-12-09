import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  CODE_INDEX_WRITER_FENCED_ERROR,
  acquireCodeIndexWriterLease,
} from "../../indexer/codeIndexWriterLease.js";
import { connect, makeArrowTable } from "@lancedb/lancedb";
import { describe, expect } from "vitest";
import {
  retrievalChunkSchema,
  retrievalRelationSchema,
} from "./lanceDbSchemas.js";

import { LanceDbRetrievalRepository } from "./LanceDbRetrievalRepository.js";
import type { RetrievalFingerprint } from "@agentlink/protocol/retrieval-fingerprint";
import type { RetrievalPublicationRequest } from "@agentlink/protocol/retrieval-publication";
import type { RetrievalSourceFreshness } from "@agentlink/protocol/retrieval-query";
import {
  describeRetrievalRepositoryContract,
  type RetrievalRepositoryContractInstance,
} from "../../test/retrievalRepositoryContract.js";
import { withRetrievalStoreLock } from "./retrievalStoreLock.js";
import { partitionTests } from "../../testing/testParts.js";

// Runs as three parallel files: this one and the .part2 and .part3 files.
const { it } = partitionTests(3);

const fingerprint: RetrievalFingerprint = {
  schemaVersion: 1,
  recordSchemaVersion: 1,
  relationSchemaVersion: 1,
  chunker: {
    id: "lancedb-contract",
    version: 1,
    configurationHash: "lancedb-contract-v1",
  },
  embedding: {
    provider: "contract",
    model: "contract-embedding",
    endpointContract: "contract-v1",
    dimensions: 3,
  },
};

// Each contract test performs many real on-disk LanceDB commits with native
// index rebuilds (~0.7s for the heaviest alone), so allow for suite load.
const LANCEDB_CONTRACT_TEST_TIMEOUT_MS = 30_000;

async function createLanceDbContractInstance(): Promise<RetrievalRepositoryContractInstance> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "agentlink-lancedb-retrieval-contract-"),
  );
  const freshness = new Map<string, RetrievalSourceFreshness>();
  const repository = new LanceDbRetrievalRepository({
    root,
    embeddingDimensions: 3,
    freshnessVerifier: {
      verify: async (source) =>
        freshness.get(source.id) ?? { status: "current" },
    },
  });
  return {
    repository,
    controller: {
      setSourceFreshness(sourceId, value) {
        freshness.set(sourceId, value);
      },
      setEmbeddingAvailable(available) {
        repository.setEmbeddingAvailable(available);
      },
      setIndexAvailability(availability) {
        repository.setIndexAvailability(availability);
      },
    },
    cleanup: async () => {
      await repository.close();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

describeRetrievalRepositoryContract(
  "LanceDbRetrievalRepository",
  createLanceDbContractInstance,
  { testTimeoutMs: LANCEDB_CONTRACT_TEST_TIMEOUT_MS, it },
);

describe("LanceDbRetrievalRepository persistence", () => {
  it("rejects mutations after its code-index writer lease is displaced", async () => {
    await withStore(async (root) => {
      const firstLease = await acquireCodeIndexWriterLease({
        storeRoot: root,
        workspaceScopeId: "workspace:test",
        ownerId: "worker:first",
        protocolVersion: "v4",
      });
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        codeIndexWriterLease: firstLease,
      });
      try {
        await repository.migrate(fingerprint);
        await acquireCodeIndexWriterLease({
          storeRoot: root,
          workspaceScopeId: "workspace:test",
          ownerId: "worker:successor",
          protocolVersion: "v4",
          options: { isOwnerAlive: () => false },
        });

        await expect(
          repository.deleteSourceIdPrefix("code:workspace:test:"),
        ).rejects.toThrow(CODE_INDEX_WRITER_FENCED_ERROR);
      } finally {
        await repository.close();
      }
    });
  });

  it("renews its writer lease before releasing the store lock", async () => {
    await withStore(async (root) => {
      const lease = await acquireCodeIndexWriterLease({
        storeRoot: root,
        workspaceScopeId: "workspace:test",
        ownerId: "worker:first",
        protocolVersion: "v4",
        // Long past the stale limit, as after a slow maintenance run.
        options: { now: () => 1_000 },
      });
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        codeIndexWriterLease: lease,
      });
      try {
        await repository.migrate(fingerprint);
        await repository.optimize();
        await expect(
          acquireCodeIndexWriterLease({
            storeRoot: root,
            workspaceScopeId: "workspace:test",
            ownerId: "worker:second",
            protocolVersion: "v4",
          }),
        ).rejects.toThrow("code_index_writer_busy");
      } finally {
        await repository.close();
      }
    });
  });

  it("finds new rows without rewriting native indexes for a small change", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
      });
      const unindexedRows = async () => {
        const connection = await connect(root);
        const table = await connection.openTable("retrieval_chunks");
        try {
          const stats = await table.indexStats("retrieval_search_text_fts");
          return stats?.numUnindexedRows;
        } finally {
          table.close();
          connection.close();
        }
      };
      const publish = async (name: string) => {
        const request = publication(name, `revision-${name}`);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        await repository.refreshNativeIndexes();
      };
      const search = async () =>
        await repository.query({
          mode: "lexical",
          text: publication("second", "revision-second").chunks[0]!.content,
          limit: 10,
        } as Parameters<typeof repository.query>[0]);
      try {
        await repository.migrate(fingerprint);
        await publish("first");
        await repository.optimize();
        expect(await unindexedRows()).toBe(0);

        await publish("second");
        expect(await unindexedRows()).toBeGreaterThan(0);
        expect(await repository.lexicalReadiness()).toEqual({
          status: "ready",
        });
        expect(JSON.stringify(await search())).toContain("second");

        await repository.optimize();
        expect(await unindexedRows()).toBe(0);
        expect(JSON.stringify(await search())).toContain("second");
      } finally {
        await repository.close();
      }
    });
  });

  it("reports a never-migrated store as missing", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
      });
      try {
        expect(await repository.health()).toMatchObject({
          status: "unavailable",
          reason: "missing_index",
          fingerprintDisposition: "initialize",
        });
      } finally {
        await repository.close();
      }
    });
  });

  it("probes lexical readiness without creating a missing store or lock", async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-lancedb-readiness-"),
    );
    const root = path.join(parent, "missing-store");
    const repository = new LanceDbRetrievalRepository({ root });
    try {
      expect(await repository.lexicalReadiness()).toEqual({
        status: "unavailable",
        reason: "missing_index",
      });
      expect(repository.metrics()).toEqual({
        sourcesScanned: 0,
        sourcesPublished: 0,
        sourcesDeleted: 0,
        recordsAdded: 0,
        recordsRemoved: 0,
        queries: 0,
        lexicalQueries: 0,
        vectorQueries: 0,
        hybridQueries: 0,
        recoveries: 0,
        snapshotsCreated: 0,
        snapshotsRestored: 0,
        repairs: 0,
        optimizations: 0,
      });
      await expect(fs.stat(root)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fs.stat(`${root}.lock`)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await repository.close();
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("rehydrates active records, metrics, and snapshots after reopening", async () => {
    await withStore(async (root) => {
      const first = repository(root);
      await first.migrate(fingerprint);
      const request = publication("persisted", "revision-1");
      await first.preparePublication(request);
      await first.commitPublication(request.publicationId);
      const snapshot = await first.createSnapshot("persisted-snapshot");
      const snapshotId = snapshot.snapshot?.id;
      if (!snapshotId) throw new Error("Snapshot ID was not returned");
      expect(first.metrics()).toMatchObject({
        sourcesScanned: 1,
        sourcesPublished: 1,
        snapshotsCreated: 1,
      });
      await first.close();

      const reopened = repository(root);
      try {
        expect(await reopened.inspectFingerprint(fingerprint)).toBe(
          "compatible",
        );
        expect(
          (
            await reopened.query({
              text: "durable retrieval",
              mode: "lexical",
              limit: 10,
            })
          ).candidates.map((candidate) => candidate.chunk.id),
        ).toEqual(["chunk:revision-1"]);
        expect(reopened.metrics()).toMatchObject({
          sourcesScanned: 1,
          sourcesPublished: 1,
          snapshotsCreated: 1,
          queries: 1,
        });
        await reopened.deleteSource({ sourceId: request.source.id });
        expect(await reopened.restoreSnapshot(snapshotId)).toMatchObject({
          status: "restored",
          snapshot: { id: snapshotId, label: "persisted-snapshot" },
        });
        expect(
          (
            await reopened.query({
              text: "durable retrieval",
              mode: "lexical",
              limit: 10,
            })
          ).candidates,
        ).toHaveLength(1);
      } finally {
        await reopened.close();
      }
    });
  });

  it("recovers a prepared publication after reopening without exposing it", async () => {
    await withStore(async (root) => {
      const first = repository(root);
      await first.migrate(fingerprint);
      const request = publication("pending", "revision-pending");
      await first.preparePublication(request);
      await first.close();

      const reopened = repository(root);
      try {
        expect(await reopened.health()).toMatchObject({
          pendingPublications: 1,
          sourceCount: 0,
          chunkCount: 0,
        });
        expect(await reopened.recoverPublications()).toMatchObject({
          status: "repaired",
          abandonedPublications: 1,
        });
        expect(
          await reopened.commitPublication(request.publicationId),
        ).toMatchObject({ status: "not_found" });
      } finally {
        await reopened.close();
      }
    });
  });

  it("persists deletion tombstones across reopening", async () => {
    await withStore(async (root) => {
      const first = repository(root);
      await first.migrate(fingerprint);
      const current = publication("current", "revision-2", {
        observedAt: "2026-07-25T02:00:00.000Z",
      });
      await first.preparePublication(current);
      await first.commitPublication(current.publicationId);
      await first.deleteSource({ sourceId: current.source.id });
      await first.close();

      const reopened = repository(root);
      try {
        const stale = publication("stale", "revision-1", {
          observedAt: "2026-07-25T01:00:00.000Z",
        });
        await reopened.preparePublication(stale);
        expect(
          await reopened.commitPublication(stale.publicationId),
        ).toMatchObject({
          status: "stale_source",
          recordsAdded: 0,
        });
      } finally {
        await reopened.close();
      }
    });
  });

  it("keeps credential-free lexical retrieval healthy with nullable vectors", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({ root });
      const lexicalFingerprint: RetrievalFingerprint = {
        ...fingerprint,
        embedding: null,
      };
      const request = publication("lexical-only", "revision-lexical");
      request.chunks[0]!.embedding = null;
      try {
        await repository.migrate(lexicalFingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        expect(await repository.health()).toMatchObject({
          status: "ready",
          lexical: "ready",
          vector: "not_configured",
          embeddingCredentials: "not_required",
        });
        expect(
          (
            await repository.query({
              text: "durable retrieval",
              mode: "lexical",
              limit: 10,
            })
          ).candidates.map((candidate) => candidate.chunk.id),
        ).toEqual(["chunk:revision-lexical"]);
      } finally {
        await repository.close();
      }
    });
  });

  it("keeps the lexical winner when hybrid retrieval includes null vectors", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
      });
      const request = publication("mixed", "revision-mixed");
      request.chunks = [
        {
          ...request.chunks[0]!,
          id: "chunk:lexical-winner",
          content: "durable retrieval exact lexical winner",
          embedding: null,
        },
        {
          ...request.chunks[0]!,
          id: "chunk:vector-only",
          content: "unrelated vector candidate",
          embedding: [1, 0, 0],
        },
      ];
      request.expectedChunkIds = request.chunks.map((chunk) => chunk.id);
      request.relations = [];
      request.expectedRelationIds = [];
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        const lexical = await repository.query({
          text: "durable retrieval exact lexical winner",
          mode: "lexical",
          limit: 2,
        });
        const hybrid = await repository.query({
          text: "durable retrieval exact lexical winner",
          embedding: [1, 0, 0],
          mode: "hybrid",
          limit: 2,
        });
        expect(lexical.candidates[0]?.chunk.id).toBe("chunk:lexical-winner");
        expect(hybrid.candidates[0]?.chunk.id).toBe("chunk:lexical-winner");
      } finally {
        await repository.close();
      }
    });
  });

  it("degrades unindexed queries on oversized stores instead of hydrating them", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        maxUnindexedQueryChunks: 2,
      });
      const request = publication("oversized", "revision-oversized");
      request.chunks = [0, 1, 2].map((index) => ({
        ...request.chunks[0]!,
        id: `chunk:oversized-${index}`,
        content: `durable retrieval state ${index}`,
      }));
      request.expectedChunkIds = request.chunks.map((chunk) => chunk.id);
      request.relations = [];
      request.expectedRelationIds = [];
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        const result = await repository.query({
          text: "durable retrieval",
          mode: "lexical",
          limit: 10,
        });
        expect(result.candidates).toEqual([]);
        expect(result.degradedReason).toBe("lexical_index_unavailable");
        expect(repository.metrics().queries).toBe(1);
      } finally {
        await repository.close();
      }
    });
  });

  it("serves oversized indexed stores through bounded native candidates", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        maxUnindexedQueryChunks: 2,
      });
      const request = publication("indexed-large", "revision-indexed-large");
      request.chunks = [0, 1, 2].map((index) => ({
        ...request.chunks[0]!,
        id: `chunk:indexed-large-${index}`,
        content: `durable retrieval state ${index}`,
        location: {
          path: "src/storage/retrieval/example.ts",
          startLine: index * 10 + 1,
          endLine: index * 10 + 5,
        },
      }));
      request.expectedChunkIds = request.chunks.map((chunk) => chunk.id);
      request.relations = [];
      request.expectedRelationIds = [];
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        const result = await repository.query({
          text: "durable retrieval",
          mode: "lexical",
          limit: 10,
          diversity: { maxPerSource: 3, collapseOverlaps: false },
        });
        expect(result.degradedReason).toBeUndefined();
        expect(
          result.candidates.map((candidate) => candidate.chunk.id).sort(),
        ).toEqual([
          "chunk:indexed-large-0",
          "chunk:indexed-large-1",
          "chunk:indexed-large-2",
        ]);
      } finally {
        await repository.close();
      }
    });
  });

  it("surfaces actionable native index creation failures", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        indexOperations: {
          async createLexical() {
            throw new Error("fixture FTS build failed");
          },
          async createScalar() {},
          async validateVector() {},
        },
      });
      try {
        await repository.migrate(fingerprint);
        expect(await repository.health()).toMatchObject({
          status: "degraded",
          lexical: "unavailable",
          reason: "lexical_index_unavailable",
          details: {
            lexical_index_unavailable: "fixture FTS build failed",
          },
        });
      } finally {
        await repository.close();
      }
    });
  });

  it("refreshes deferred native indexes without compacting the store", async () => {
    await withStore(async (root) => {
      let lexicalRefreshes = 0;
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        indexOperations: {
          async createLexical() {
            lexicalRefreshes += 1;
          },
          async createScalar() {},
          async validateVector() {},
        },
      });
      const request = publication("deferred", "revision-deferred");
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);

        expect(await repository.lexicalReadiness()).toMatchObject({
          status: "unavailable",
          reason: "lexical_index_unavailable",
          detail: "Native indexes require refresh",
        });
        expect(await repository.health()).toMatchObject({
          status: "unavailable",
          lexical: "unavailable",
        });

        await repository.refreshNativeIndexes();

        expect(lexicalRefreshes).toBe(1);
        expect(await repository.lexicalReadiness()).toEqual({
          status: "ready",
        });
        expect(repository.metrics().optimizations).toBe(0);

        await repository.refreshNativeIndexes();
        await repository.optimize();
        expect(lexicalRefreshes).toBe(1);
      } finally {
        await repository.close();
      }
    });
  });

  it("maintains existing native indexes across publications without replacing them", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
      });
      const first = publication("first-native", "revision-first");
      const second = publication("second-native", "revision-second");
      let connection: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(first);
        await repository.commitPublication(first.publicationId);
        await repository.refreshNativeIndexes();
        const indexRoot = path.join(root, "retrieval_chunks.lance", "_indices");
        const initial = new Set(await fs.readdir(indexRoot));

        await repository.preparePublication(second);
        await repository.commitPublication(second.publicationId);
        await repository.refreshNativeIndexes();
        const maintained = await fs.readdir(indexRoot);
        // A small change leaves the existing index files alone; store
        // maintenance folds it in.
        expect(new Set(maintained)).toEqual(initial);
        await repository.optimize();

        connection = await connect(root, { readConsistencyInterval: 0 });
        const table = await connection.openTable("retrieval_chunks");
        try {
          const indices = await table.listIndices();
          expect(indices).toHaveLength(3);
          for (const index of indices) {
            const stats = await table.indexStats(index.name);
            expect(stats?.numUnindexedRows).toBe(0);
            expect(stats?.numIndexedRows).toBe(await table.countRows());
          }
          await table.dropIndex("retrieval_search_text_fts");
        } finally {
          table.close();
        }
        const third = publication("third-native", "revision-third");
        await repository.preparePublication(third);
        await repository.commitPublication(third.publicationId);
        await repository.refreshNativeIndexes();
        await repository.optimize();
        const maintainedTable = await connection.openTable("retrieval_chunks");
        try {
          for (const index of await maintainedTable.listIndices()) {
            const stats = await maintainedTable.indexStats(index.name);
            expect(stats?.numUnindexedRows).toBe(0);
          }
        } finally {
          maintainedTable.close();
        }
        expect(await repository.lexicalReadiness()).toEqual({
          status: "ready",
        });
      } finally {
        connection?.close();
        await repository.close();
      }
    });
  });

  it("deletes an owned source prefix without hydrating filtered source payloads", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
      });
      const owned = publication("owned-prefix", "revision-owned-prefix", {
        sourceId: "code:workspace_%:owned.ts",
      });
      const neighbor = publication(
        "neighbor-prefix",
        "revision-neighbor-prefix",
        {
          sourceId: "code:workspace-A:neighbor.ts",
        },
      );
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublicationBatch([owned, neighbor]);
        await repository.commitPublicationBatch([
          owned.publicationId,
          neighbor.publicationId,
        ]);
        await repository.refreshNativeIndexes();

        await expect(
          repository.deleteSourceIdPrefix("code:workspace_%:"),
        ).resolves.toEqual({ sourcesDeleted: 1, recordsRemoved: 3 });
        expect(await repository.inspectSource(owned.source.id)).toBeNull();
        expect(
          await repository.inspectSource(neighbor.source.id),
        ).not.toBeNull();
        expect(await repository.lexicalReadiness()).toMatchObject({
          status: "unavailable",
          detail: "Native indexes require refresh",
        });
      } finally {
        await repository.close();
      }
    });
  });

  it("defers native index refresh across source deletion", async () => {
    await withStore(async (root) => {
      let lexicalRefreshes = 0;
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        indexOperations: {
          async createLexical() {
            lexicalRefreshes += 1;
          },
          async createScalar() {},
          async validateVector() {},
        },
      });
      const request = publication(
        "delete-deferred",
        "revision-delete-deferred",
      );
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        await repository.refreshNativeIndexes();
        expect(lexicalRefreshes).toBe(1);

        await expect(
          repository.deleteSource({
            sourceId: request.source.id,
            expectedRevisionId: request.source.revision.id,
          }),
        ).resolves.toMatchObject({ status: "deleted" });
        expect(lexicalRefreshes).toBe(1);
        expect(await repository.lexicalReadiness()).toMatchObject({
          status: "unavailable",
          detail: "Native indexes require refresh",
        });

        await repository.refreshNativeIndexes();
        expect(lexicalRefreshes).toBe(2);
        expect(await repository.lexicalReadiness()).toEqual({
          status: "ready",
        });
      } finally {
        await repository.close();
      }
    });
  });

  it("preserves deferred native indexes during compatible reopen migration", async () => {
    await withStore(async (root) => {
      const first = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
      });
      const request = publication("interrupted", "revision-interrupted");
      await first.migrate(fingerprint);
      await first.preparePublication(request);
      await first.commitPublication(request.publicationId);
      await first.close();

      let lexicalRefreshes = 0;
      const reopened = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        deferNativeIndexRefresh: true,
        indexOperations: {
          async createLexical() {
            lexicalRefreshes += 1;
          },
          async createScalar() {},
          async validateVector() {},
        },
      });
      try {
        expect(await reopened.lexicalReadiness()).toMatchObject({
          status: "unavailable",
          reason: "lexical_index_unavailable",
        });
        expect(await reopened.migrate(fingerprint)).toMatchObject({
          status: "up_to_date",
        });
        expect(lexicalRefreshes).toBe(0);
        expect(await reopened.lexicalReadiness()).toMatchObject({
          status: "unavailable",
          detail: "Native indexes require refresh",
        });
        await reopened.refreshNativeIndexes();
        expect(lexicalRefreshes).toBe(1);
        expect(await reopened.lexicalReadiness()).toEqual({ status: "ready" });
      } finally {
        await reopened.close();
      }
    });
  });

  it("serves committed reads while index maintenance holds the writer lock", async () => {
    await withStore(async (root) => {
      const writer = repository(root);
      const request = publication(
        "concurrent-read",
        "revision-concurrent-read",
      );
      await writer.migrate(fingerprint);
      await writer.preparePublication(request);
      await writer.commitPublication(request.publicationId);
      await writer.close();

      let releaseMaintenance!: () => void;
      const maintenanceReleased = new Promise<void>((resolve) => {
        releaseMaintenance = resolve;
      });
      let maintenanceStarted!: () => void;
      const maintenanceWasStarted = new Promise<void>((resolve) => {
        maintenanceStarted = resolve;
      });
      const maintenance = withRetrievalStoreLock(root, async () => {
        maintenanceStarted();
        await maintenanceReleased;
      });
      await maintenanceWasStarted;

      const reader = repository(root);
      try {
        const reads = Promise.all([
          reader.inspectFingerprint(fingerprint),
          reader.structuralSnapshot({ expectedFingerprint: fingerprint }),
          reader.lexicalReadiness(),
          reader.health(),
          reader.query({
            text: "durable retrieval",
            mode: "lexical",
            limit: 10,
          }),
        ]);
        const [disposition, structural, readiness, health, query] =
          await Promise.race([
            reads,
            new Promise<never>((_, reject) => {
              const timeout = setTimeout(
                () =>
                  reject(new Error("concurrent reads blocked on writer lock")),
                1_000,
              );
              timeout.unref();
            }),
          ]);

        expect(disposition).toBe("compatible");
        expect(structural).toMatchObject({
          status: "ready",
          sources: [{ source: { id: request.source.id } }],
        });
        expect(readiness).toEqual({ status: "ready" });
        expect(health).toMatchObject({
          status: "ready",
          sourceCount: 1,
          chunkCount: 1,
        });
        expect(query.candidates.map((candidate) => candidate.chunk.id)).toEqual(
          [request.chunks[0]!.id],
        );
        expect(reader.metrics()).toMatchObject({
          queries: 1,
          lexicalQueries: 1,
        });

        releaseMaintenance();
        await maintenance;
        await reader.query({
          text: "durable retrieval",
          mode: "lexical",
          limit: 10,
        });
        expect(reader.metrics()).toMatchObject({
          queries: 2,
          lexicalQueries: 2,
        });
        await reader.close();

        const reopened = repository(root);
        try {
          await reopened.listSources();
          expect(reopened.metrics()).toMatchObject({
            queries: 2,
            lexicalQueries: 2,
          });
        } finally {
          await reopened.close();
        }
      } finally {
        releaseMaintenance();
        await maintenance;
        await reader.close();
      }
    });
  });

  it("serializes close behind in-flight work and rejects later operations", async () => {
    await withStore(async (root) => {
      let releaseIndex!: () => void;
      const indexReleased = new Promise<void>((resolve) => {
        releaseIndex = resolve;
      });
      let indexStarted!: () => void;
      const indexWasStarted = new Promise<void>((resolve) => {
        indexStarted = resolve;
      });
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
        indexOperations: {
          async createLexical() {
            indexStarted();
            await indexReleased;
          },
          async createScalar() {},
          async validateVector() {},
        },
      });
      const migration = repository.migrate(fingerprint);
      await indexWasStarted;
      let closed = false;
      const closing = repository.close().then(() => {
        closed = true;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      expect(closed).toBe(false);
      releaseIndex();
      await migration;
      await closing;
      await expect(repository.health()).rejects.toThrow(
        "retrieval_store_closed",
      );
    });
  });

  it("does not sweep generations while an activation may still be in flight", async () => {
    await withStore(async (root) => {
      const seeded = repository(root);
      const request = publication("sweep", "revision-sweep");
      await seeded.migrate(fingerprint);
      await seeded.preparePublication(request);
      await seeded.commitPublication(request.publicationId);
      await seeded.close();

      // These rows can be newly copied by an activation that has not yet
      // advanced its source pointer, so optimize must leave them untouched.
      const connection = await connect(root, { readConsistencyInterval: 0 });
      const chunks = await connection.openTable("retrieval_chunks");
      const staleChunk = {
        ...request.chunks[0]!,
        id: "chunk:stale",
        generation: "generation:stale",
      };
      await chunks.add(
        makeArrowTable(
          [
            {
              chunk_id: staleChunk.id,
              source_id: request.source.id,
              revision_id: request.source.revision.id,
              generation: "generation:stale",
              search_text: staleChunk.content,
              embedding: [0, 1, 0],
              payload_json: JSON.stringify(staleChunk),
            },
            {
              chunk_id: "chunk:ghost",
              source_id: "source:ghost",
              revision_id: "revision-ghost",
              generation: "generation:ghost",
              search_text: "ghost",
              embedding: [0, 0, 1],
              payload_json: JSON.stringify({
                ...staleChunk,
                id: "chunk:ghost",
                sourceId: "source:ghost",
              }),
            },
          ],
          { schema: retrievalChunkSchema(3) },
        ),
      );
      const relations = await connection.openTable("retrieval_relations");
      await relations.add(
        makeArrowTable(
          [
            {
              relation_id: "relation:stale",
              source_id: request.source.id,
              revision_id: request.source.revision.id,
              generation: "generation:stale",
              payload_json: JSON.stringify({
                ...request.relations[0]!,
                id: "relation:stale",
                generation: "generation:stale",
              }),
            },
          ],
          { schema: retrievalRelationSchema() },
        ),
      );
      chunks.close();
      relations.close();
      connection.close();

      const swept = repository(root);
      try {
        await swept.migrate(fingerprint);
        const optimized = await swept.optimize();
        expect(optimized.staleRecordsRemoved).toBeUndefined();

        const verify = await connect(root, { readConsistencyInterval: 0 });
        const verifyChunks = await verify.openTable("retrieval_chunks");
        const verifyRelations = await verify.openTable("retrieval_relations");
        const chunkRows = (await verifyChunks.query().toArray()).map(
          (row: { toJSON(): unknown }) => row.toJSON(),
        ) as Array<{ chunk_id: string }>;
        const relationRows = (await verifyRelations.query().toArray()).map(
          (row: { toJSON(): unknown }) => row.toJSON(),
        ) as Array<{ relation_id: string }>;
        expect(chunkRows.map((row) => row.chunk_id)).toEqual(
          expect.arrayContaining([
            "chunk:revision-sweep",
            "chunk:stale",
            "chunk:ghost",
          ]),
        );
        expect(relationRows.map((row) => row.relation_id)).toEqual(
          expect.arrayContaining(["relation:revision-sweep", "relation:stale"]),
        );
        verifyChunks.close();
        verifyRelations.close();
        verify.close();
      } finally {
        await swept.close();
      }
    });
  });

  it("stores each chunk embedding once, in the embedding column", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
      });
      const request = publication("slim", "revision-slim");
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);

        const rows = await readChunkRows(root);
        expect(rows).toHaveLength(1);
        expect(JSON.parse(rows[0]!.payload_json)).not.toHaveProperty(
          "embedding",
        );
        expect(rows[0]!.embedding).toEqual([1, 0, 0]);

        const { candidates } = await repository.query({
          text: "durable retrieval",
          mode: "lexical",
          limit: 10,
        });
        expect(candidates.map((candidate) => candidate.chunk)).toEqual([
          request.chunks[0],
        ]);
      } finally {
        await repository.close();
      }
    });
  });

  it("slims legacy chunk payloads in place when optimizing", async () => {
    await withStore(async (root) => {
      const seeded = repository(root);
      const request = publication("legacy", "revision-legacy");
      await seeded.migrate(fingerprint);
      await seeded.preparePublication(request);
      await seeded.commitPublication(request.publicationId);
      await seeded.close();

      // Rows written before payloads were slimmed repeat the embedding. Source
      // text that merely mentions an embedding key must survive the rewrite.
      const legacyChunk = {
        ...request.chunks[0]!,
        content: 'mentions ,"embedding":[9] in source text',
      };
      const connection = await connect(root, { readConsistencyInterval: 0 });
      const chunks = await connection.openTable("retrieval_chunks");
      await chunks.update({
        where: `chunk_id = '${legacyChunk.id}'`,
        values: { payload_json: JSON.stringify(legacyChunk) },
      });
      chunks.close();
      connection.close();
      expect(JSON.parse((await readChunkRows(root))[0]!.payload_json)).toEqual(
        legacyChunk,
      );

      const maintained = repository(root);
      try {
        await maintained.migrate(fingerprint);
        await maintained.optimize();
        const [row] = await readChunkRows(root);
        const { embedding: _embedding, ...slim } = legacyChunk;
        expect(row!.payload_json).toBe(JSON.stringify(slim));
        expect(row!.embedding).toEqual([1, 0, 0]);

        const { candidates } = await maintained.query({
          text: "durable retrieval",
          mode: "lexical",
          limit: 10,
        });
        expect(candidates.map((candidate) => candidate.chunk)).toEqual([
          legacyChunk,
        ]);
        // A later pass is a no-op for the already slimmed rows.
        await maintained.optimize();
        expect((await readChunkRows(root))[0]!.payload_json).toBe(
          JSON.stringify(slim),
        );
      } finally {
        await maintained.close();
      }
    });
  });

  it("compacts fragmented chunk writes", async () => {
    await withStore(async (root) => {
      const repository = new LanceDbRetrievalRepository({
        root,
        embeddingDimensions: 3,
      });
      const request = publication("fragmented", "revision-fragmented");
      request.chunks = Array.from({ length: 700 }, (_, index) => ({
        ...request.chunks[0]!,
        id: `chunk:fragmented:${index}`,
        content: `fragmented durable retrieval ${index}`,
        embedding: index % 5 === 0 ? null : [1, 0, 0],
      }));
      request.expectedChunkIds = request.chunks.map((chunk) => chunk.id);
      request.relations = [];
      request.expectedRelationIds = [];
      try {
        await repository.migrate(fingerprint);
        await repository.preparePublication(request);
        await repository.commitPublication(request.publicationId);
        const optimized = await repository.optimize();
        expect(optimized).toMatchObject({ status: "optimized" });
        expect(optimized.recordsCompacted).toBeGreaterThan(0);
      } finally {
        await repository.close();
      }
    });
  });
});

async function readChunkRows(
  root: string,
): Promise<Array<{ payload_json: string; embedding: number[] | null }>> {
  const connection = await connect(root, { readConsistencyInterval: 0 });
  const table = await connection.openTable("retrieval_chunks");
  try {
    const rows = await table.query().toArray();
    return rows.map((row: { toJSON(): unknown }) =>
      JSON.parse(JSON.stringify(row.toJSON())),
    );
  } finally {
    table.close();
    connection.close();
  }
}

function repository(root: string): LanceDbRetrievalRepository {
  return new LanceDbRetrievalRepository({
    root,
    embeddingDimensions: 3,
  });
}

async function withStore(run: (root: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "agentlink-lancedb-retrieval-persistence-"),
  );
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function publication(
  publicationId: string,
  revisionId: string,
  options: { observedAt?: string; sourceId?: string } = {},
): RetrievalPublicationRequest {
  const sourceId = options.sourceId ?? "source:durable";
  const generation = `generation:${publicationId}`;
  const content = "durable retrieval state";
  const chunkId = `chunk:${revisionId}`;
  return {
    publicationId,
    generation,
    source: {
      id: sourceId,
      namespace: "code",
      kind: "file",
      revision: {
        id: revisionId,
        contentHash: `hash:${revisionId}`,
        observedAt: options.observedAt ?? "2026-07-25T00:00:00.000Z",
      },
      path: "src/storage/retrieval/example.ts",
      content,
      metadata: { language: "typescript" },
    },
    chunks: [
      {
        id: chunkId,
        sourceId,
        revisionId,
        generation,
        content,
        embedding: [1, 0, 0],
        location: {
          path: "src/storage/retrieval/example.ts",
          startLine: 1,
          endLine: 1,
        },
        metadata: { language: "typescript" },
      },
    ],
    relations: [
      {
        id: `relation:${revisionId}`,
        sourceId,
        revisionId,
        generation,
        fromId: chunkId,
        toId: `symbol:${sourceId}`,
        kind: "declares",
        metadata: {},
      },
    ],
    expectedChunkIds: [chunkId],
    expectedRelationIds: [`relation:${revisionId}`],
  };
}
