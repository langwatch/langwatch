/**
 * One text for values that say the same, and short keys for long texts: V8 hashes texts over
 * 16,383 characters by length alone, so a lookup by them compares each with every other.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { createHash } from "node:crypto";

import { valuesInText } from "./experiment-comparison-limit.rules.ts";
import { type CountValues, isFields, isPresent } from "./experiment-incomplete-cells.rules.ts";

const LONGEST_KEY = 1000;

/** A text of a fixed length that stands for this one. */
export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The text itself, or its digest when it is long. */
export const lookupKey = (text: string): string =>
  text.length > LONGEST_KEY ? digestOf(text) : text;

/** One call a level, and no object for its arguments, so a deep value does not run out of stack. */
function writeText(held: unknown, parts: string[]): void {
  let separator = "";
  if (Array.isArray(held)) {
    parts.push("[");
    for (const item of held) {
      parts.push(separator);
      writeText(item, parts);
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
    if (!isPresent(field)) continue;
    parts.push(separator, JSON.stringify(name), ":");
    writeText(field, parts);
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
  count,
}: Readonly<{ value: unknown; count?: CountValues }>): string {
  const parts: string[] = [];
  writeText(value, parts);
  const text = parts.join("");
  count?.(parts.length + valuesInText(text));
  return text;
}
