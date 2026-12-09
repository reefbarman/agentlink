import type { RetrievalChunkRecord } from "@agentlink/protocol/retrieval-records";

/**
 * Active chunk rows keep each embedding once, in the binary `embedding`
 * column. Before this, `payload_json` repeated it as JSON text, which made up
 * about 95% of a chunk row (a 1536-dimension embedding is ~30 KB of text but
 * ~6 KB as float32) and multiplied the cost of every compaction rewrite.
 *
 * Staged rows still carry the embedding in their payload: their batch content
 * digests cover the producer's full-precision values, which the float32 column
 * cannot reproduce. They are stripped when copied into the active tables.
 */
export function serializeActiveChunkPayload(
  chunk: RetrievalChunkRecord,
): string {
  const { embedding: _embedding, ...rest } = chunk;
  return JSON.stringify(rest);
}

/** Strips the embedding from a staged chunk payload for the active tables. */
export function toActiveChunkPayloadJson(payloadJson: string): string {
  return serializeActiveChunkPayload(
    JSON.parse(payloadJson) as RetrievalChunkRecord,
  );
}

/**
 * Rebuilds a chunk record from an active row. Rows written before payloads
 * were slimmed still hold the embedding in `payload_json`; that copy wins so
 * their behavior is unchanged.
 */
export function chunkRecordFromActiveRow(row: {
  payload_json: string;
  embedding?: unknown;
}): RetrievalChunkRecord {
  const record = JSON.parse(row.payload_json) as Omit<
    RetrievalChunkRecord,
    "embedding"
  > &
    Partial<Pick<RetrievalChunkRecord, "embedding">>;
  if (record.embedding !== undefined) return record as RetrievalChunkRecord;
  return { ...record, embedding: embeddingFromColumn(row.embedding) };
}

function embeddingFromColumn(value: unknown): readonly number[] | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value as number[];
  if (typeof value === "object" && Symbol.iterator in value) {
    return Array.from(value as Iterable<number>, Number);
  }
  return null;
}

/**
 * SQL that removes a non-null embedding array from legacy active payloads in
 * place. Chunk records are built with `id` first, so the embedding key follows
 * a comma; a payload where it does not is simply left as it was. A JSON string value
 * cannot contain an unescaped `"embedding":[`, so source text that mentions it
 * is left alone. `"embedding":null` is kept: it is tiny and stays explicit.
 */
export const LEGACY_CHUNK_EMBEDDING_PREDICATE = `payload_json LIKE '%,"embedding":[%'`;
export const STRIP_LEGACY_CHUNK_EMBEDDING_SQL = `regexp_replace(payload_json, ',"embedding":\\[[^\\]]*\\]', '')`;
