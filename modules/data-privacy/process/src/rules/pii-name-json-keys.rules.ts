/**
 * The JSON keys of a text, which say what the value after them is.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { isIdentifierKey } from "./pii-identifiers.rules.ts";

const JSON_KEY = /(?<!\\)\\*"([\p{L}\p{M}\p{N}_ .-]{1,80}?)\\*"\s{0,3}:/gu;

/** The JSON key before each place of a text, asked in order, and whether it is inside a key. */
export function jsonKeysOf(
  text: string,
): (at: number) => { isKey: boolean; key: string; isIdentifier: boolean } {
  const keys = Array.from(text.matchAll(JSON_KEY), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    key: match[0].toLowerCase(),
  }));
  let next = 0;
  let key = "";
  let isIdentifier = false;
  return (at) => {
    for (let found = keys[next]; found && found.end <= at; found = keys[next]) {
      key = found.key;
      const before = text.slice(Math.max(0, found.start - 32), found.start);
      isIdentifier = isIdentifierKey({ key, before });
      next += 1;
    }
    return { isKey: (keys[next]?.start ?? Number.POSITIVE_INFINITY) <= at, key, isIdentifier };
  };
}
