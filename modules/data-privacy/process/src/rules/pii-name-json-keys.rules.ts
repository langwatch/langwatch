/**
 * The JSON keys of a text, which say what the value after them is.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { asFieldName, isThingKey, isIdentifierKey, isProductKey } from "./pii-identifiers.rules.ts";

/** What may end before the comma of a next key: no letter, or a JSON word, whole or cut off. */
const VALUE_END =
  String.raw`[^\p{L}\p{M} \t]|(?<!\p{L})(?:true|false|null|none|nan)` +
  String.raw`|^(?:r?ue|a?lse|s?e|u?ll|l)?`;

/** A key stands first in its object or line, or after a value and a comma, not after prose. */
const JSON_KEY = new RegExp(
  String.raw`(?=[\\"])(?<=(?:^|[{[\n\r]|(?:${VALUE_END})[ \t]*,)[ \t]*)` +
    String.raw`\\*"([\p{L}\p{M}\p{N}_ .'’/-]{1,80}?)\\*"\s*:`,
  "giu",
);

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
      isIdentifier = isIdentifierKey({ key: found.field, before });
      isProduct = isProductKey({ key: found.field, before });
      isThing = isThingKey({ key: found.field, before });
      next += 1;
    }
    const isKey = (keys[next]?.start ?? Number.POSITIVE_INFINITY) <= at;
    return { isKey, key, keyEnd, isIdentifier, isProduct, isThing };
  };
}
