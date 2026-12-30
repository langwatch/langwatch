/**
 * Shared OTLP body read + decompress + parse for both LangWatch OTel
 * receivers (project-scoped traces, org-scoped governance ingest), which
 * share the wire shape but compose their own auth, tenancy and pipeline.
 */

import { promisify } from "node:util";
import { brotliDecompress, gunzip, inflate, zstdDecompress } from "node:zlib";

import type {
  IExportLogsServiceRequest,
  IExportMetricsServiceRequest,
  IExportTraceServiceRequest,
} from "@opentelemetry/otlp-transformer";
import * as rootModule from "@opentelemetry/otlp-transformer/build/src/generated/root.js";

import {
  OtlpBodyTooLargeError,
  OtlpBodyUnreadableError,
  OtlpUnsupportedEncodingError,
} from "./errors.ts";
import { attachLogEventNames } from "./log-event-name.ts";

const gunzipAsync = promisify(gunzip);
const inflateAsync = promisify(inflate);
const brotliDecompressAsync = promisify(brotliDecompress);
const zstdDecompressAsync = promisify(zstdDecompress);

/** One generated collector message: decodes wire bytes, re-encodes a parsed body. */
type OtlpMessageType<T> = Readonly<{
  decode(buf: Uint8Array): T;
  encode(message: T): { finish(): Uint8Array };
}>;

/** The three collector request messages this package reads off the generated root. */
export type OtlpProtobufRoot = Readonly<{
  opentelemetry: {
    proto: {
      collector: {
        trace: { v1: { ExportTraceServiceRequest: OtlpMessageType<IExportTraceServiceRequest> } };
        logs: { v1: { ExportLogsServiceRequest: OtlpMessageType<IExportLogsServiceRequest> } };
        metrics: {
          v1: { ExportMetricsServiceRequest: OtlpMessageType<IExportMetricsServiceRequest> };
        };
      };
    };
  };
}>;

const COLLECTOR_REQUEST_PATHS = [
  ["opentelemetry", "proto", "collector", "trace", "v1", "ExportTraceServiceRequest"],
  ["opentelemetry", "proto", "collector", "logs", "v1", "ExportLogsServiceRequest"],
  ["opentelemetry", "proto", "collector", "metrics", "v1", "ExportMetricsServiceRequest"],
] as const;

function isMessageTypeAt(root: unknown, path: readonly string[]): boolean {
  const found = path.reduce<unknown>(
    (node, key) =>
      (typeof node === "object" || typeof node === "function") && node !== null
        ? Reflect.get(node, key)
        : undefined,
    root,
  );
  return (
    (typeof found === "object" || typeof found === "function") &&
    found !== null &&
    typeof Reflect.get(found, "decode") === "function" &&
    typeof Reflect.get(found, "encode") === "function"
  );
}

function isOtlpProtobufRoot(value: unknown): value is OtlpProtobufRoot {
  return COLLECTOR_REQUEST_PATHS.every((path) => isMessageTypeAt(value, path));
}

/**
 * `.../generated/root` is CommonJS: a bundler's interop shim (Vite) puts the
 * exports on `.default`, Node's own ESM loader leaves them on the namespace —
 * reading `default` first, namespace second, covers both.
 */
function loadOtlpProtobufRoot(): OtlpProtobufRoot {
  const candidate: unknown = Reflect.get(rootModule, "default") ?? rootModule;
  if (!isOtlpProtobufRoot(candidate)) {
    throw new Error("The generated OTLP protobuf root does not carry the collector request types");
  }
  return candidate;
}

export const otlpProtobufRoot: OtlpProtobufRoot = loadOtlpProtobufRoot();

const root = otlpProtobufRoot;

const traceRequestType = root.opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest;
const logRequestType = root.opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest;
const metricsRequestType =
  root.opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest;

/** The bytes as their own ArrayBuffer, copied only when the view does not span its whole buffer. */
function toArrayBuffer(buf: Uint8Array): ArrayBuffer {
  const whole =
    buf.buffer instanceof ArrayBuffer &&
    buf.byteOffset === 0 &&
    buf.byteLength === buf.buffer.byteLength;
  return whole ? (buf.buffer as ArrayBuffer) : (new Uint8Array(buf).buffer as ArrayBuffer);
}

/**
 * The default read cap and post-decompress cap, as one number: a compressed
 * body's expansion ratio is chosen by the sender and cannot be trusted.
 * Applied here because the governance ingest routes carry no `bodyLimit`.
 */
export const OTLP_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** The cap a caller reads one body under; {@link OTLP_MAX_BODY_BYTES} when it names none. */
export type OtlpBodyLimit = Readonly<{ maxBytes?: number }>;

/**
 * Node reports the cap as a RangeError with this code rather than anything
 * zlib-specific, and it is the only signal distinguishing "too big" from a
 * genuinely corrupt stream.
 */
function isOutputLimitExceeded(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE"
  );
}

type Decompressor = (buf: Buffer, opts: { maxOutputLength: number }) => Promise<Buffer>;

const DECOMPRESSORS = {
  gzip: gunzipAsync,
  deflate: inflateAsync,
  br: brotliDecompressAsync,
  zstd: zstdDecompressAsync,
} as const satisfies Record<string, Decompressor>;

type SupportedEncoding = keyof typeof DECOMPRESSORS;

function isSupportedEncoding(encoding: string): encoding is SupportedEncoding {
  return encoding in DECOMPRESSORS;
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function startsWith(buf: Buffer, magic: Buffer): boolean {
  return buf.subarray(0, magic.length).equals(magic);
}

/**
 * The encoding a body's leading bytes announce, or null. Exporters send zstd
 * with no Content-Encoding, or gzip under a wrong one, so the header cannot be
 * trusted; deflate and brotli have no magic number and stay header-driven.
 */
function sniffEncoding(buf: Buffer): SupportedEncoding | null {
  if (startsWith(buf, GZIP_MAGIC)) return "gzip";
  if (startsWith(buf, ZSTD_MAGIC)) return "zstd";
  return null;
}

/**
 * Swallows the throw: a torn-down stream's `releaseLock()` can throw from a
 * `finally` block, which would REPLACE the real error already on its way out.
 */
function releaseQuietly(reader: { releaseLock: () => void }): void {
  try {
    reader.releaseLock();
  } catch {
    // See above: the failure already on its way out is the diagnosis.
    return;
  }
}

/** Same reasoning as {@link releaseQuietly}, for the over-size cancel path. */
async function cancelQuietly(reader: { cancel: () => Promise<void> }): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // The refusal we are about to throw is the diagnosis, not this.
    return;
  }
}

/**
 * Consuming the stream by hand (not `req.arrayBuffer()`, which buffers the
 * whole body first) applies the byte bound before that memory is spent, and
 * every failure — already consumed, dropped, over-size — is the sender's, not a 500.
 */
function acquireReader(
  stream: ReadableStream<Uint8Array>,
): ReadableStreamDefaultReader<Uint8Array> {
  try {
    return stream.getReader();
  } catch (error) {
    throw new OtlpBodyUnreadableError({ cause: error });
  }
}

/** Drain the reader, refusing the body the moment it passes the byte bound. */
async function drainWithinLimit(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let held = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    held += value.byteLength;
    if (held > maxBytes) {
      await cancelQuietly(reader);
      throw new OtlpBodyTooLargeError({ maxBytes, encoding: null });
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks);
}

async function readWireBody(req: OtlpBodySource, maxBytes: number): Promise<Buffer> {
  const stream = req.body;
  if (!stream) return Buffer.alloc(0);

  const reader = acquireReader(stream);

  try {
    return await drainWithinLimit(reader, maxBytes);
  } catch (error) {
    // The size refusal is our own verdict and keeps its own status; anything
    // else ended the read from the other end of the connection.
    if (error instanceof OtlpBodyTooLargeError) throw error;
    throw new OtlpBodyUnreadableError({ cause: error });
  } finally {
    releaseQuietly(reader);
  }
}

/** What the reader needs of a request: its body stream and its headers. */
export type OtlpBodySource = Pick<Request, "body" | "headers">;

/**
 * Reads the request body and decompresses it (see {@link decodeOtlpBody}). The
 * body is read before the encoding is known, since its magic bytes may decide
 * it; the read is already bounded by the cap.
 */
export async function readOtlpBody(
  req: OtlpBodySource,
  { maxBytes = OTLP_MAX_BODY_BYTES }: OtlpBodyLimit = {},
): Promise<ArrayBuffer> {
  return decodeOtlpBody(await readWireBody(req, maxBytes), req.headers.get("content-encoding"), {
    maxBytes,
  });
}

/**
 * Decompresses by the body's magic bytes (gzip, zstd), falling back to the
 * `Content-Encoding` header. Throws on an unsupported encoding or a body over
 * the cap, bounded by each decoder's `maxOutputLength`.
 */
export async function decodeOtlpBody(
  bytes: Uint8Array,
  headerEncoding: string | null,
  { maxBytes = OTLP_MAX_BODY_BYTES }: OtlpBodyLimit = {},
): Promise<ArrayBuffer> {
  if (bytes.byteLength > maxBytes) {
    throw new OtlpBodyTooLargeError({ maxBytes, encoding: headerEncoding });
  }
  // A view, not a copy: a trace export may be tens of MiB.
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const encoding = sniffEncoding(raw) ?? headerEncoding;

  if (!encoding || encoding === "identity") {
    return toArrayBuffer(bytes);
  }

  if (!isSupportedEncoding(encoding)) {
    throw new OtlpUnsupportedEncodingError({ encoding });
  }

  // Widened to the shared signature deliberately: the entries differ in their
  // options type (ZlibOptions vs BrotliOptions vs ZstdOptions), so calling the
  // indexed union directly is not something TypeScript will resolve.
  const decompress: Decompressor = DECOMPRESSORS[encoding];

  try {
    return toArrayBuffer(await decompress(raw, { maxOutputLength: maxBytes }));
  } catch (error) {
    if (isOutputLimitExceeded(error)) {
      throw new OtlpBodyTooLargeError({ maxBytes, encoding });
    }
    // Anything else the decoder raises here is a body that does not decompress —
    // truncated by a disconnect, or not the encoding it claimed. Both are the
    // sender's, and neither is a reason to answer 500.
    throw new OtlpBodyUnreadableError({ cause: error });
  }
}

export type OtlpParseResult<T> = { ok: true; request: T } | { ok: false; error: string };

/**
 * Parses an OTLP/HTTP traces export request. Accepts protobuf (default) or
 * JSON (Content-Type `application/json`), falling back to JSON-then-protobuf
 * for misconfigured callers, matching /v1/traces.
 */
export function parseOtlpTraces(
  body: ArrayBuffer,
  contentType?: string | null,
): OtlpParseResult<IExportTraceServiceRequest> {
  if (body.byteLength === 0) {
    return { ok: true, request: { resourceSpans: [] } };
  }
  return parseWithFallback<IExportTraceServiceRequest>(body, contentType, traceRequestType);
}

export function parseOtlpLogs(
  body: ArrayBuffer,
  contentType?: string | null,
): OtlpParseResult<IExportLogsServiceRequest> {
  if (body.byteLength === 0) {
    return { ok: true, request: { resourceLogs: [] } };
  }
  const parsed = parseWithFallback<IExportLogsServiceRequest>(body, contentType, logRequestType);
  if (parsed.ok && !namesJson(contentType)) {
    restoreEventNames({ request: parsed.request, body });
  }
  return parsed;
}

/**
 * Best effort: the request already decoded, so a body the field walk cannot
 * read (a JSON fallback, say) keeps what the decoder produced.
 */
function restoreEventNames({
  request,
  body,
}: {
  request: IExportLogsServiceRequest;
  body: ArrayBuffer;
}): void {
  try {
    attachLogEventNames({ request, bytes: new Uint8Array(body) });
  } catch {
    return;
  }
}

export function parseOtlpMetrics(
  body: ArrayBuffer,
  contentType?: string | null,
): OtlpParseResult<IExportMetricsServiceRequest> {
  if (body.byteLength === 0) {
    return { ok: true, request: { resourceMetrics: [] } };
  }
  return parseWithFallback<IExportMetricsServiceRequest>(body, contentType, metricsRequestType);
}

/** A JSON `Content-Type`, whatever its case and parameters (`application/json; charset=utf-8`). */
function namesJson(contentType: string | null | undefined): boolean {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

function parseWithFallback<T>(
  body: ArrayBuffer,
  contentType: string | null | undefined,
  protoType: {
    decode: (buf: Uint8Array) => T;
    encode: (msg: T) => { finish: () => Uint8Array };
  },
): OtlpParseResult<T> {
  let request: T;
  try {
    if (namesJson(contentType)) {
      request = JSON.parse(Buffer.from(body).toString("utf-8")) as T;
    } else {
      request = protoType.decode(new Uint8Array(body));
    }
    return { ok: true, request };
  } catch (firstErr) {
    // JSON-then-protobuf-encode fallback (mirrors hardened /v1/traces path):
    // some clients send JSON without Content-Type, or protobuf-shaped bytes
    // with `application/json`. Re-encoding validates structure and
    // normalises wire-format quirks before downstream consumers see it.
    try {
      const json = JSON.parse(Buffer.from(body).toString("utf-8")) as T;
      request = protoType.decode(new Uint8Array(protoType.encode(json).finish()));
      return { ok: true, request };
    } catch (jsonErr) {
      // The size is context for the numbers printed beside it, not a verdict of
      // its own: `index out of range: 57 + 1307648 > 2070` only means something
      // against how much actually arrived, and a JSON position says little
      // without the end it stopped short of. It is also the one fact about the
      // body we can state without quoting a byte of it.
      return {
        ok: false,
        error: (
          `Failed to parse OTLP body (${body.byteLength} bytes): ` +
          `${describeParseFailure(firstErr)}` +
          ` (json fallback: ${describeParseFailure(jsonErr)})`
        ).slice(0, MAX_FAILURE_MESSAGE),
      };
    }
  }
}

/** Long enough to keep a decoder's structural detail, short enough to log. */
const MAX_FAILURE_DETAIL = 120;

/**
 * Bounded here rather than left to add up from the parts: two details and a
 * byte count already sum close to this, so the guarantee is stated once
 * instead of re-derived whenever a piece changes width.
 */
const MAX_FAILURE_MESSAGE = 300;

/**
 * A parser's error message, reduced to what is safe to repeat. JSON failures
 * are rebuilt (fixed phrasing + position) since SyntaxError used to leak body
 * bytes into logs; protobuf failures keep their own structural-only words.
 */
function describeParseFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);

  if (err instanceof SyntaxError || /is not valid JSON/.test(message)) {
    return describeJsonFailure(message);
  }

  return message
    .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
    .replace(/'(?:[^'\\]|\\.)*'/g, "'…'")
    .replace(/`(?:[^`\\]|\\.)*`/g, "`…`")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, MAX_FAILURE_DETAIL);
}

/**
 * Built from the parser's verdict, never from its quotation of the input.
 * The position is the one detail worth keeping: it says how far into the body
 * the sender got before the bytes stopped making sense.
 */
function describeJsonFailure(message: string): string {
  if (/Unexpected end of JSON input/.test(message)) {
    return "invalid JSON: unexpected end of input";
  }

  const position = /position (\d+)/.exec(message)?.[1];
  return position ? `invalid JSON at position ${position}` : "invalid JSON: unexpected token";
}
