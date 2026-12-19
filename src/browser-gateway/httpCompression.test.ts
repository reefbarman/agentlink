import * as http from "http";
import * as zlib from "zlib";
import { describe, expect, it } from "vitest";
import {
  appendVaryHeader,
  ifNoneMatchMatches,
  isCompressibleContentType,
  negotiateContentEncoding,
  writeCompressedResponse,
} from "./httpCompression.js";

function createMockResponse(
  acceptEncoding?: string,
  method = "GET",
): {
  res: http.ServerResponse;
  getStatus: () => number | undefined;
  getHeaders: () => http.OutgoingHttpHeaders;
  getBody: () => Buffer;
} {
  let statusCode: number | undefined;
  let headers: http.OutgoingHttpHeaders = {};
  const chunks: Buffer[] = [];
  const res = {
    req: {
      method,
      headers: acceptEncoding ? { "accept-encoding": acceptEncoding } : {},
    },
    writeHead(status: number, responseHeaders: http.OutgoingHttpHeaders) {
      statusCode = status;
      headers = responseHeaders;
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getBody: () => Buffer.concat(chunks),
  };
}

describe("httpCompression", () => {
  it("prefers brotli over gzip when both are accepted equally", () => {
    expect(negotiateContentEncoding("gzip, deflate, br")).toBe("br");
    expect(negotiateContentEncoding("gzip;q=1.0, br;q=0.5")).toBe("gzip");
    expect(negotiateContentEncoding("br;q=0, gzip")).toBe("gzip");
    expect(negotiateContentEncoding("br;q=0, gzip;q=0")).toBeNull();
    expect(negotiateContentEncoding("identity")).toBeNull();
    expect(negotiateContentEncoding("*")).toBe("br");
    expect(negotiateContentEncoding(undefined)).toBeNull();
  });

  it("matches strong, weak, comma-separated, and wildcard If-None-Match headers", () => {
    expect(ifNoneMatchMatches('"v1:dist/app.js"', '"v1:dist/app.js"')).toBe(
      true,
    );
    expect(ifNoneMatchMatches('W/"v1:dist/app.js"', '"v1:dist/app.js"')).toBe(
      true,
    );
    expect(
      ifNoneMatchMatches('"other", "v1:dist/app.js"', '"v1:dist/app.js"'),
    ).toBe(true);
    expect(ifNoneMatchMatches("*", '"v1:dist/app.js"')).toBe(true);
    expect(ifNoneMatchMatches('"v0:dist/app.js"', '"v1:dist/app.js"')).toBe(
      false,
    );
  });

  it("identifies compressible content types", () => {
    expect(isCompressibleContentType("application/json; charset=utf-8")).toBe(
      true,
    );
    expect(isCompressibleContentType("text/javascript; charset=utf-8")).toBe(
      true,
    );
    expect(isCompressibleContentType("image/svg+xml")).toBe(true);
    expect(isCompressibleContentType("image/png")).toBe(false);
    expect(isCompressibleContentType("application/octet-stream")).toBe(false);
  });

  it("appends Vary without duplicating Accept-Encoding", () => {
    expect(appendVaryHeader(undefined, "Accept-Encoding")).toBe(
      "Accept-Encoding",
    );
    expect(appendVaryHeader("Origin", "Accept-Encoding")).toBe(
      "Origin, Accept-Encoding",
    );
    expect(appendVaryHeader("Origin, accept-encoding", "Accept-Encoding")).toBe(
      "Origin, accept-encoding",
    );
  });

  it("compresses large JSON responses with brotli or gzip and sets Vary", () => {
    const payload = JSON.stringify({ data: "hello world ".repeat(200) });

    const brMock = createMockResponse("gzip, br");
    writeCompressedResponse(brMock.res, 200, payload, {
      "Content-Type": "application/json; charset=utf-8",
    });
    expect(brMock.getStatus()).toBe(200);
    expect(brMock.getHeaders()["Content-Encoding"]).toBe("br");
    expect(brMock.getHeaders().Vary).toBe("Accept-Encoding");
    expect(brMock.getHeaders()["Content-Length"]).toBe(brMock.getBody().length);
    expect(brMock.getBody().length).toBeLessThan(Buffer.byteLength(payload));
    expect(zlib.brotliDecompressSync(brMock.getBody()).toString("utf-8")).toBe(
      payload,
    );

    const gzipMock = createMockResponse("gzip");
    writeCompressedResponse(gzipMock.res, 200, payload, {
      "Content-Type": "application/json; charset=utf-8",
    });
    expect(gzipMock.getHeaders()["Content-Encoding"]).toBe("gzip");
    expect(zlib.gunzipSync(gzipMock.getBody()).toString("utf-8")).toBe(payload);
  });

  it("skips compression for small payloads, non-compressible types, and no Accept-Encoding", () => {
    const smallMock = createMockResponse("br, gzip");
    writeCompressedResponse(smallMock.res, 200, '{"ok":true}', {
      "Content-Type": "application/json",
    });
    expect(smallMock.getHeaders()["Content-Encoding"]).toBeUndefined();
    expect(smallMock.getBody().toString("utf-8")).toBe('{"ok":true}');

    const pngBuffer = Buffer.alloc(4096, 1);
    const pngMock = createMockResponse("br, gzip");
    writeCompressedResponse(pngMock.res, 200, pngBuffer, {
      "Content-Type": "image/png",
    });
    expect(pngMock.getHeaders()["Content-Encoding"]).toBeUndefined();
    expect(pngMock.getBody().length).toBe(4096);

    const headMock = createMockResponse("br, gzip", "HEAD");
    const payload = JSON.stringify({ data: "head test ".repeat(200) });
    writeCompressedResponse(headMock.res, 200, payload, {
      "Content-Type": "application/json",
    });
    expect(headMock.getHeaders()["Content-Encoding"]).toBe("br");
    expect(headMock.getBody().length).toBe(0);
    expect(Number(headMock.getHeaders()["Content-Length"])).toBeGreaterThan(0);
  });
});
