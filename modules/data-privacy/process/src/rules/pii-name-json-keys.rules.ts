/**
 * The JSON keys of a text, which say what the value after them is.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { asFieldName, isThingKey, isIdentifierKey, isProductKey } from "./pii-identifiers.rules.ts";
import { jsonOwnersOf } from "./pii-json-objects.rules.ts";

/** A key stands first in its object or line, or after a comma; other quotes are a value's. */
const JSON_KEY =
  /(?=[\\"])(?<=(?:^|[{,[\n\r])[ \t]*)\\*"([\p{L}\p{M}\p{N}_ .'’/-]{1,80}?)\\*"\s*:/gu;

/** Characters read before a key for the object it is in, the indents of its lines included. */
const KEY_REACH = 160;

/** What the JSON key before a place of a text says of it. */
export type JsonPlace = Readonly<{
  /** Whether the place is inside a key. */
  isKey: boolean;
  key: string;
  keyEnd: number;
  /** Whether the key names an identifier: a model, a type, an id. */
  isIdentifier: boolean;
  /** Whether it names a model, a product or a company, which are written like people too. */
  isProduct: boolean;
  /** Whether it names a file, a tool or a project, which can hold a full name. */
  isThing: boolean;
}>;

/** The JSON key before each place of a text, asked in order. */
export function jsonKeysOf(text: string): (at: number) => JsonPlace {
  const keys = Array.from(text.matchAll(JSON_KEY), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    key: match[0].toLowerCase(),
    field: asFieldName(match[0]),
  }));
  const ownerAt = jsonOwnersOf(text);
  let next = 0;
  let key = "";
  let keyEnd = 0;
  let isIdentifier = false;
  let isProduct = false;
  let isThing = false;
  return (at) => {
    for (let found = keys[next]; found && found.end <= at; found = keys[next]) {
      key = found.key;
      const before = text.slice(Math.max(0, found.start - KEY_REACH), found.start);
      keyEnd = found.end;
      const placed = { key: found.field, before, owner: ownerAt(found.start) };
      isIdentifier = isIdentifierKey(placed);
      isProduct = isProductKey(placed);
      isThing = isThingKey(placed);
      next += 1;
    }
    const isKey = (keys[next]?.start ?? Number.POSITIVE_INFINITY) <= at;
    return { isKey, key, keyEnd, isIdentifier, isProduct, isThing };
  };
}
