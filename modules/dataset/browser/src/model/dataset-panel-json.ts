import { formatJsonCellValue } from "./editable-cell-value.ts";

/** The text with whitespace removed everywhere except inside JSON strings. */
const withoutStructuralWhitespace = (text: string): string => {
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
};

/**
 * JSON text indented for reading, or the stored text untouched when re-serialising would change
 * it (integers beyond 2^53 lose digits, `1.0` becomes `1`).
 */
export const formatPanelValue = (value: string): { formatted: string; isJson: boolean } => {
  const result = formatJsonCellValue(value);
  if (!result.isJson) return result;
  const isLossless =
    withoutStructuralWhitespace(result.formatted) === withoutStructuralWhitespace(value.trim());
  return isLossless ? result : { formatted: value, isJson: true };
};
