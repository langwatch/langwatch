/**
 * One text for values that say the same, and short keys for long texts: V8 hashes texts over
 * 16,383 characters by length alone, so a lookup by them compares each with every other.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { createHash } from "node:crypto";

import { valuesInText } from "./experiment-comparison-limit.rules.ts";
import { type CountValues, isFields, isPresent } from "./experiment-incomplete-cells.rules.ts";

const LONGEST_KEY = 1000;
const DIGEST_LENGTH = 64;
const NOTHING: ReadonlySet<string> = new Set();

/** A text of a fixed length that stands for this one. */
export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The text itself, or its digest when it is long. */
export const lookupKey = (text: string): string =>
  text.length > LONGEST_KEY ? digestOf(text) : text;

/** The same, never longer than a digest: for a text that is joined with others many times. */
export const shortKey = (text: string): string =>
  text.length > DIGEST_LENGTH ? digestOf(text) : text;

/** One call a level, and no object for its arguments, so a deep value does not run out of stack. */
function writeText(held: unknown, parts: string[], leftOut: ReadonlySet<string>): void {
  let separator = "";
  if (Array.isArray(held)) {
    parts.push("[");
    // Empty items at the end say the same as none.
    for (const item of held.slice(0, held.findLastIndex(isPresent) + 1)) {
      parts.push(separator);
      writeText(item, parts, leftOut);
      separator = ",";
    }
    parts.push("]");
    return;
  }
  if (!isFields(held)) {
    parts.push(isPresent(held) ? JSON.stringify(held) : "null");
    return;
  }
  parts.push("{");
  for (const name of Object.keys(held).toSorted()) {
    const field = held[name];
    if (!isPresent(field) || leftOut.has(name)) continue;
    parts.push(separator, JSON.stringify(name), ":");
    writeText(field, parts, leftOut);
    separator = ",";
  }
  parts.push("}");
}

/**
 * The same text for values that differ only in the order of their fields, or in empty ones. It is
 * joined once, as a text joined at each level is copied at each. No object is built: one with a
 * number as a name takes room for every number below it.
 */
export function asText({
  value,
  leftOut = NOTHING,
  count,
}: Readonly<{
  value: unknown;
  /** The names of fields to leave out, at any depth. */
  leftOut?: ReadonlySet<string>;
  count?: CountValues;
}>): string {
  const parts: string[] = [];
  writeText(value, parts, leftOut);
  const text = parts.join("");
  count?.(parts.length + valuesInText(text));
  return text;
}
