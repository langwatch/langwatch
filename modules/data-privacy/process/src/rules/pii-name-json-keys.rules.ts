/**
 * The JSON keys of a text, which say what the value after them is.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { isIdentifierKey } from "./pii-identifiers.rules.ts";

/** A key stands first in its object or line, or after a comma; other quotes are a value's. */
const JSON_KEY =
  /(?=[\\"])(?<=(?:^|[{,[\n\r])[ \t]*)\\*"([\p{L}\p{M}\p{N}_ .'’/-]{1,80}?)\\*"\s*:/gu;

/** Characters read before a key for the object it is in, the indents of its lines included. */
const KEY_REACH = 160;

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
      const before = text.slice(Math.max(0, found.start - KEY_REACH), found.start);
      isIdentifier = isIdentifierKey({ key, before });
      next += 1;
    }
    return { isKey: (keys[next]?.start ?? Number.POSITIVE_INFINITY) <= at, key, isIdentifier };
  };
}
