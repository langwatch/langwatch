/**
 * JSON text on its way to an analysis service and back: the service reads `\u003c` as letters
 * beside the next word, and a mask that covers part of an escape leaves a lone backslash.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */
import { z } from "zod";

/** A `\u0020` to `\u007e` escape, after any escaped backslashes. */
const ESCAPED_PRINTABLE = /(?<!\\)((?:\\\\)*)\\u00([2-7][0-9a-fA-F])/g;
/** A backslash that escapes nothing, right before a mask. */
const SPLIT_ESCAPE = /(?<!\\)((?:\\\\)*)\\(?=\[[A-Z_]+\])/g;
/** A quoted string of valid JSON. */
const QUOTED_STRING = /"[^"\\]*(?:\\[^][^"\\]*)*"/g;
const NESTED_JSON_START = /^\s*[[{]/;
/** How deep JSON inside JSON strings is mended. */
const MAX_LEVELS = 6;
/** The printable characters a JSON string must escape, and DEL. */
const KEPT_ESCAPED = new Set(['"', "\\", "\u007f"]);

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The text with escaped punctuation written plainly, when it is JSON, where both mean the same. */
export function withPlainPunctuation(text: string): string {
  if (!text.includes("\\u00") || !isJson(text)) return text;
  return text.replace(ESCAPED_PRINTABLE, (escape: string, before: string, code: string) => {
    const char = String.fromCharCode(Number.parseInt(code, 16));
    return KEPT_ESCAPED.has(char) ? escape : before + char;
  });
}

/** Broken JSON text without its lone backslashes, when that makes it JSON again. */
function mended(text: string): string {
  if (isJson(text)) return text;
  const whole = text.replace(SPLIT_ESCAPE, "$1");
  return isJson(whole) ? whole : text;
}

/** Valid JSON text with the JSON inside its strings, such as a tool's arguments, mended too. */
function withMendedStrings(text: string, level = 1): string {
  if (level === MAX_LEVELS || !text.includes("\\\\[")) return text;
  return text.replace(QUOTED_STRING, (quoted) => {
    if (!quoted.includes("\\\\[")) return quoted;
    const inner = z.string().parse(JSON.parse(quoted));
    if (!NESTED_JSON_START.test(inner)) return quoted;
    const whole = mended(inner);
    const result = isJson(whole) ? withMendedStrings(whole, level + 1) : whole;
    return result === inner ? quoted : JSON.stringify(result);
  });
}

/** The cleared text without the backslashes a mask left alone, when they broke the sent JSON. */
export function withWholeEscapes({ sent, cleared }: { sent: string; cleared: string }): string {
  if (!cleared.includes("\\[") || !isJson(sent)) return cleared;
  const whole = mended(cleared);
  return isJson(whole) ? withMendedStrings(whole) : cleared;
}
