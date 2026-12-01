import { IMAGE_PROXY_MAX_URLS } from "@langwatch/stored-object-contract";

/** An outside address, ending where JSON, HTML or markdown would end it. */
const OUTSIDE_ADDRESS = /https?:\/\/[^\s"'<>()[\]{}\\`]+/g;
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
      for (const [address] of value.matchAll(OUTSIDE_ADDRESS)) {
        if (encoder.encode(address).byteLength <= MAX_ADDRESS_BYTES) found.add(address);
      }
    } else if (Array.isArray(value)) {
      pending.push(...value);
    } else if (value !== null && typeof value === "object") {
      pending.push(...Object.values(value));
    }
  }

  return [...found].slice(0, IMAGE_PROXY_MAX_URLS);
}
