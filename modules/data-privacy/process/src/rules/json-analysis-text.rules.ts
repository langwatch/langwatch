/**
 * JSON text on its way to an analysis service and back: the service reads `<` as letters
 * beside the next word, and a mask that covers part of an escape leaves a lone backslash.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */

/** A ` ` to `~` escape, after any escaped backslashes. */
const ESCAPED_PRINTABLE = /(?<!\\)((?:\\\\)*)\\u00([2-7][0-9a-fA-F])/g;
/** A backslash that escapes nothing, right before a mask. */
const SPLIT_ESCAPE = /(?<!\\)((?:\\\\)*)\\(?=\[[A-Z_]+\])/g;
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

/** The cleared text without the backslashes a mask left alone, when they broke the sent JSON. */
export function withWholeEscapes({ sent, cleared }: { sent: string; cleared: string }): string {
  const mended = cleared.replace(SPLIT_ESCAPE, "$1");
  if (mended === cleared || isJson(cleared)) return cleared;
  return isJson(sent) ? mended : cleared;
}
