import type * as http from "http";
import * as zlib from "zlib";

export type SupportedContentEncoding = "br" | "gzip";

/** Minimum uncompressed payload size (bytes) worth compressing. */
export const COMPRESSION_MIN_BYTES = 1024;

/**
 * Parse an HTTP `Accept-Encoding` header and pick the best supported encoding
 * (`br` preferred over `gzip`), respecting `q=0` exclusions and quality weights.
 */
export function negotiateContentEncoding(
  acceptEncodingHeader: string | string[] | undefined,
): SupportedContentEncoding | null {
  if (!acceptEncodingHeader) return null;
  const raw = Array.isArray(acceptEncodingHeader)
    ? acceptEncodingHeader.join(",")
    : acceptEncodingHeader;
  if (!raw.trim()) return null;

  let brQuality = 0;
  let gzipQuality = 0;
  let wildcardQuality = 0;
  let brExplicit = false;
  let gzipExplicit = false;

  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rawToken, ...params] = trimmed.split(";");
    const token = rawToken.trim().toLowerCase();
    let quality = 1;
    for (const param of params) {
      const [key, value] = param.trim().split("=");
      if (key?.trim().toLowerCase() === "q" && value !== undefined) {
        const parsed = Number.parseFloat(value.trim());
        quality = Number.isFinite(parsed)
          ? Math.max(0, Math.min(1, parsed))
          : 0;
      }
    }
    if (token === "br") {
      brExplicit = true;
      brQuality = Math.max(brQuality, quality);
    } else if (token === "gzip" || token === "x-gzip") {
      gzipExplicit = true;
      gzipQuality = Math.max(gzipQuality, quality);
    } else if (token === "*") {
      wildcardQuality = Math.max(wildcardQuality, quality);
    }
  }

  const effectiveBr = brExplicit ? brQuality : wildcardQuality;
  const effectiveGzip = gzipExplicit ? gzipQuality : wildcardQuality;
  if (effectiveBr <= 0 && effectiveGzip <= 0) return null;
  if (effectiveBr >= effectiveGzip && effectiveBr > 0) return "br";
  return effectiveGzip > 0 ? "gzip" : null;
}

export function isCompressibleContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/javascript" ||
    mime === "application/manifest+json" ||
    mime === "image/svg+xml" ||
    mime === "font/ttf"
  );
}

export function compressBuffer(
  content: Buffer,
  encoding: SupportedContentEncoding,
  options: { staticAsset?: boolean } = {},
): Buffer {
  if (encoding === "br") {
    return zlib.brotliCompressSync(content, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: options.staticAsset ? 5 : 4,
      },
    });
  }
  return zlib.gzipSync(content, {
    level: options.staticAsset ? 6 : 5,
  });
}

export function appendVaryHeader(
  existing: http.OutgoingHttpHeader | undefined,
  value: string,
): string {
  if (!existing) return value;
  const existingStr = Array.isArray(existing)
    ? existing.join(", ")
    : String(existing);
  const parts = existingStr
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.some((part) => part.toLowerCase() === value.toLowerCase())) {
    return existingStr;
  }
  return [...parts, value].join(", ");
}

export function ifNoneMatchMatches(
  ifNoneMatch: string | string[] | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch) return false;
  const raw = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(",") : ifNoneMatch;
  const normalizedTarget = etag.replace(/^W\//, "").trim();
  for (const candidate of raw.split(",")) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (trimmed === "*") return true;
    if (trimmed.replace(/^W\//, "").trim() === normalizedTarget) {
      return true;
    }
  }
  return false;
}

/**
 * Write a complete response body with optional brotli/gzip compression negotiated
 * from `req.headers["accept-encoding"]` (or `res.req` when `req` is omitted).
 */
export function writeCompressedResponse(
  res: http.ServerResponse,
  status: number,
  body: string | Buffer,
  headers: http.OutgoingHttpHeaders,
  options: {
    req?: http.IncomingMessage;
    minBytes?: number;
    staticAsset?: boolean;
  } = {},
): void {
  const rawBuffer = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf-8");
  const req = options.req ?? res.req;
  const contentTypeHeader = headers["Content-Type"] ?? headers["content-type"];
  const contentType =
    typeof contentTypeHeader === "string"
      ? contentTypeHeader
      : Array.isArray(contentTypeHeader)
        ? (contentTypeHeader[0] ?? "")
        : "";
  const compressible =
    isCompressibleContentType(contentType) &&
    rawBuffer.byteLength >= (options.minBytes ?? COMPRESSION_MIN_BYTES);

  const responseHeaders: http.OutgoingHttpHeaders = { ...headers };
  if (compressible) {
    responseHeaders.Vary = appendVaryHeader(
      responseHeaders.Vary ?? responseHeaders.vary,
      "Accept-Encoding",
    );
    delete responseHeaders.vary;
  }

  const encoding = compressible
    ? negotiateContentEncoding(req?.headers["accept-encoding"])
    : null;
  if (encoding) {
    const compressed = compressBuffer(rawBuffer, encoding, {
      staticAsset: options.staticAsset,
    });
    responseHeaders["Content-Encoding"] = encoding;
    responseHeaders["Content-Length"] = compressed.byteLength;
    res.writeHead(status, responseHeaders);
    res.end(req?.method === "HEAD" ? undefined : compressed);
    return;
  }

  responseHeaders["Content-Length"] = rawBuffer.byteLength;
  res.writeHead(status, responseHeaders);
  res.end(req?.method === "HEAD" ? undefined : body);
}
