/**
 * A stored cell value as text, and JSON text without its layout. The editor and the server's
 * column filter both read cells through these, so they cannot drift apart.
 */

/**
 * A cell as the editor shows it: empty for null, the string itself, JSON text for structures.
 * A value that cannot serialise (a cycle) reads as a placeholder, not an error.
 */
export function datasetCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return "[unserializable value]";
    }
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "";
}

/** The text with whitespace removed everywhere except inside JSON strings. */
export function stripJsonWhitespace(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (!/\s/.test(char)) {
      out += char;
    }
  }
  return out;
}
