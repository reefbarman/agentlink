import type { RetrievalChunkRecord } from "@agentlink/protocol/retrieval-records";
import { describe, expect, it } from "vitest";

import {
  chunkRecordFromActiveRow,
  serializeActiveChunkPayload,
  toActiveChunkPayloadJson,
} from "./retrievalChunkPayload.js";

const chunk: RetrievalChunkRecord = {
  id: "chunk:1",
  sourceId: "source:1",
  revisionId: "revision:1",
  generation: "generation:1",
  content: 'const key = "embedding";',
  embedding: [0.25, -0.5, 1],
  metadata: { language: "typescript" },
};

describe("retrieval chunk payloads", () => {
  it("leaves the embedding out of active payloads", () => {
    const { embedding: _embedding, ...slim } = chunk;
    expect(JSON.parse(serializeActiveChunkPayload(chunk))).toEqual(slim);
    expect(JSON.parse(toActiveChunkPayloadJson(JSON.stringify(chunk)))).toEqual(
      slim,
    );
  });

  it("restores the embedding from the vector column", () => {
    const payload_json = serializeActiveChunkPayload(chunk);
    expect(
      chunkRecordFromActiveRow({ payload_json, embedding: [0.25, -0.5, 1] }),
    ).toEqual(chunk);
    expect(
      chunkRecordFromActiveRow({
        payload_json,
        embedding: new Float32Array([0.25, -0.5, 1]),
      }),
    ).toEqual(chunk);
    expect(chunkRecordFromActiveRow({ payload_json, embedding: null })).toEqual(
      { ...chunk, embedding: null },
    );
  });

  it("keeps the payload copy on rows written before payloads were slimmed", () => {
    expect(
      chunkRecordFromActiveRow({
        payload_json: JSON.stringify(chunk),
        embedding: [0, 0, 0],
      }),
    ).toEqual(chunk);
  });
});
