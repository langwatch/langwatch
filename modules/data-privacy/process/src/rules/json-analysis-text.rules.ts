/**
 * JSON text on its way to an analysis service and back: the service reads `\u003c` as letters
 * beside the next word, and a mask that covers part of an escape leaves a lone backslash.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */
import { z } from "zod";

/**
 * An escaped `<`, `>`, `&`, `'`, `=` or backtick, after any escaped backslashes. No other one is
 * read as its character: a space, digit or dash beside a number can hide it from the service.
 */
const ESCAPED_PUNCTUATION = /(?<!\\)((?:\\\\)*)\\u00(26|27|3[c-e]|60)/gi;
/** A labelled password as the service reads it: to the first space, quote or line break. */
const PASSWORD_VALUE =
  /(?:password|passwd|pwd|passphrase|secret)(?:\s|\\[ntr])*[=:](?:\s|\\[ntr])*["']?(?:(?!\\[ntr])[^\s"',;&<>]){6,}/gi;
/** A backslash that escapes nothing, right before a mask. */
const SPLIT_ESCAPE = /(?<!\\)((?:\\\\)*)\\(?=\[[A-Z_]+\])/g;
/** A quoted string of valid JSON. */
const QUOTED_STRING = /"[^"\\]*(?:\\[^][^"\\]*)*"/g;
const NESTED_JSON_START = /^\s*[[{]/;
/** How deep JSON inside JSON strings is mended. */
const MAX_LEVELS = 6;
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const punctuated = (text: string): string =>
  text.replace(
    ESCAPED_PUNCTUATION,
    (_, before: string, code: string) => before + String.fromCharCode(Number.parseInt(code, 16)),
  );

/**
 * The text with escaped punctuation written plainly, when it is JSON, where both mean the same.
 * A password keeps its escapes: the service ends one at a plain `&` and leaves the rest readable.
 */
export function withPlainPunctuation(text: string): string {
  if (!text.includes("\\u00") || !isJson(text)) return text;
  let plain = "";
  let cursor = 0;
  for (const { index, 0: password } of text.matchAll(PASSWORD_VALUE)) {
    plain += punctuated(text.slice(cursor, index)) + password;
    cursor = index + password.length;
  }
  return plain + punctuated(text.slice(cursor));
}

/** Broken JSON text without its lone backslashes, when that makes it JSON again. */
function mended(text: string): string {
  if (isJson(text)) return text;
  const whole = text.replace(SPLIT_ESCAPE, "$1");
  return isJson(whole) ? whole : text;
}

const innerOf = (quoted: string): string => z.string().parse(JSON.parse(quoted));

/**
 * Valid JSON text with the JSON inside its strings, such as a tool's arguments, mended too. A
 * string that was no JSON when it was sent stays as it is: no mask broke it.
 */
function withMendedStrings({
  sent,
  cleared,
  level = 1,
}: {
  sent: string;
  cleared: string;
  level?: number;
}): string {
  if (level === MAX_LEVELS || !cleared.includes("\\\\[")) return cleared;
  const before = sent.match(QUOTED_STRING) ?? [];
  let next = 0;
  return cleared.replace(QUOTED_STRING, (quoted) => {
    const quotedBefore = before[next++];
    if (!quoted.includes("\\\\[") || quotedBefore === undefined) return quoted;
    const inner = innerOf(quoted);
    const innerBefore = innerOf(quotedBefore);
    if (!NESTED_JSON_START.test(inner) || !isJson(innerBefore)) return quoted;
    const whole = mended(inner);
    const result = isJson(whole)
      ? withMendedStrings({ sent: innerBefore, cleared: whole, level: level + 1 })
      : whole;
    return result === inner ? quoted : JSON.stringify(result);
  });
}

/** The cleared text without the backslashes a mask left alone, when they broke the sent JSON. */
export function withWholeEscapes({ sent, cleared }: { sent: string; cleared: string }): string {
  if (!cleared.includes("\\[") || !isJson(sent)) return cleared;
  const whole = mended(cleared);
  return isJson(whole) ? withMendedStrings({ sent, cleared: whole }) : cleared;
}
