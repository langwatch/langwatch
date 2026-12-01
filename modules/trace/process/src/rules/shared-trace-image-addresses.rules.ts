import { IMAGE_PROXY_MAX_URLS } from "@langwatch/stored-object-contract";

/** An outside address, ending where JSON, HTML or markdown would end it. */
const OUTSIDE_ADDRESS = /https?:\/\/[^\s"'<>()[\]{}\\`]+/g;
/** A value that is one outside address and nothing else, kept whole: brackets are legal in it. */
const WHOLE_ADDRESS = /^https?:\/\/\S+$/;
/** A seal carries the address's UTF-8 bytes; a longer one would outgrow the signature's ceiling. */
const MAX_ADDRESS_BYTES = 2048;
const encoder = new TextEncoder();

/**
 * Every outside address a shared payload's text names, once each: the share page may draw any
 * of them as a picture, so each is handed a signed proxy address. Read after redaction, so
 * content the viewer may not see is never signed.
 */
export function sharedTraceImageAddresses(payload: unknown): string[] {
  const found = new Set<string>();
  const pending: unknown[] = [payload];
  while (pending.length > 0 && found.size < IMAGE_PROXY_MAX_URLS) {
    const value = pending.pop();
    if (typeof value === "string") {
      const read = readText(value);
      if ("nested" in read) pending.push(read.nested);
      else for (const address of read.addresses) found.add(address);
    } else if (Array.isArray(value)) {
      pending.push(...value);
    } else if (value !== null && typeof value === "object") {
      pending.push(...Object.values(value));
    }
  }

  return [...found].slice(0, IMAGE_PROXY_MAX_URLS);
}

/** JSON in a string is walked as its values; other text names its sealable addresses. */
function readText(value: string): { nested: unknown } | { addresses: string[] } {
  const text = value.trim();
  const nested = parsedJson(text);
  if (nested !== undefined) return { nested };
  const isWhole = WHOLE_ADDRESS.test(text);
  // A whole address goes first, and its own cut-off start (the match at 0) never takes a slot.
  const found = Array.from(text.matchAll(OUTSIDE_ADDRESS))
    .filter((match) => !isWhole || match.index !== 0)
    .map(([address]) => address);
  const named = isWhole ? [text, ...found] : found;
  return {
    addresses: named.filter((address) => encoder.encode(address).byteLength <= MAX_ADDRESS_BYTES),
  };
}

/** JSON held in a string, read so each address in it is seen as the whole value it is. */
function parsedJson(text: string): unknown {
  if (!text.startsWith("{") && !text.startsWith("[")) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
