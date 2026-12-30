import { z } from "zod";

import { parseBase64DataUri } from "./trace-content-part.file-decoder.ts";
import type { ContentSource } from "./trace-content-part.types.ts";

const recordSchema = z.record(z.string(), z.unknown());

export function parseRecord(value: unknown): Record<string, unknown> | null {
  const parsed = recordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

interface NormalizedMediaPart {
  type: "image" | "audio" | "video" | "document";
  source: ContentSource;
}

export function normalizeContentSource(source: unknown): ContentSource | null {
  const s = parseRecord(source);
  if (!s) return null;

  const mimeType = findFirstString(s, "mimeType", "media_type")?.toLowerCase();

  if (s.type === "url") {
    return extractTypedSource("url", findFirstString(s, "value", "url"), mimeType);
  }
  if (s.type === "data" || s.type === "base64") {
    return extractTypedSource("data", findFirstString(s, "value", "data"), mimeType);
  }
  return null;
}

function extractTypedSource(
  type: "url" | "data",
  value: string | undefined,
  mimeType: string | undefined,
): ContentSource | null {
  if (value === undefined) return null;
  return mimeType ? { type, value, mimeType } : { type, value };
}

function findFirstString(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = o[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function mediaKindForMimeType(mimeType: string): "image" | "audio" | "video" | "document" {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
}

export function convertInlineDataToMediaPart(
  o: Record<string, unknown>,
): NormalizedMediaPart | null {
  const carrier = o.inline_data ?? o.inlineData;
  const c = parseRecord(carrier);
  if (!c) return null;

  const data = typeof c.data === "string" ? c.data : undefined;
  const camelMimeType = typeof c.mimeType === "string" ? c.mimeType : undefined;
  const rawMimeType = typeof c.mime_type === "string" ? c.mime_type : camelMimeType;
  if (data === undefined || rawMimeType === undefined) return null;
  const mimeType = rawMimeType.toLowerCase();
  return {
    type: mediaKindForMimeType(mimeType),
    source: { type: "data", value: data, mimeType },
  };
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

const LINE_BREAKS = /[\r\n]+/g;
const PLAIN_TEXT_MAX_RUN = 256;

/**
 * AI SDK 7 puts a text file's text in a blob's content as it is. A short text blob is base64 only
 * when it also decodes to valid UTF-8 ("TODO" does not); past 256 characters with no space, any
 * text encoding counts, as plain text rarely runs that long.
 */
function isBlobBase64(raw: string, mimeType: string | undefined): boolean {
  const compact = raw.replace(LINE_BREAKS, "");
  if (compact.length % 4 !== 0 || !BASE64.test(compact)) return false;
  if (!mimeType?.startsWith("text/") || compact.length > PLAIN_TEXT_MAX_RUN) return true;
  try {
    UTF8.decode(Uint8Array.from(atob(compact), (c) => c.charCodeAt(0)));
    return true;
  } catch {
    return false;
  }
}

/** The GenAI semconv part types that carry media, and the field each one keeps it in. */
const SEMCONV_MEDIA_PARTS = {
  blob: { sourceType: "data", field: "content" },
  uri: { sourceType: "url", field: "uri" },
} as const;

/** The OpenTelemetry GenAI `blob` and `uri` parts; the media type decides the kind. */
function convertSemConvPartToMediaPart(o: Record<string, unknown>): NormalizedMediaPart | null {
  if (o.type !== "blob" && o.type !== "uri") return null;
  const { sourceType, field } = SEMCONV_MEDIA_PARTS[o.type];
  const raw = o[field];
  if (typeof raw !== "string") return null;

  const dataUri = sourceType === "data" ? parseBase64DataUri(raw) : null;
  const partMimeType = typeof o.mime_type === "string" ? o.mime_type.toLowerCase() : undefined;
  if (sourceType === "data" && !dataUri && !isBlobBase64(raw, partMimeType)) return null;

  const value = sourceType === "data" ? (dataUri?.base64 ?? raw.replace(LINE_BREAKS, "")) : raw;
  const mimeType = partMimeType || dataUri?.mimeType;
  const modality = typeof o.modality === "string" ? `${o.modality}/` : "";
  return {
    type: mediaKindForMimeType(mimeType || modality),
    source: mimeType ? { type: sourceType, value, mimeType } : { type: sourceType, value },
  };
}

function toMediaPart(o: Record<string, unknown>): NormalizedMediaPart | null {
  const type = o.type;
  const isMediaType =
    type === "image" || type === "audio" || type === "video" || type === "document";
  if (isMediaType && o.source) {
    const source = normalizeContentSource(o.source);
    return source ? { type, source } : null;
  }
  return convertSemConvPartToMediaPart(o) ?? convertInlineDataToMediaPart(o);
}

/** A part whose bytes sit outside `source` (Gemini `inline_data`, GenAI `blob`). */
export function isInlineDataCarrier(part: unknown): boolean {
  const o = parseRecord(part);
  if (!o) return false;

  return o.inline_data !== undefined || o.inlineData !== undefined || o.type === "blob";
}

export { toMediaPart };
