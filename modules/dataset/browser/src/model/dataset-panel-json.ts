import { stripJsonWhitespace } from "@langwatch/dataset-contract";

import { formatJsonCellValue } from "./editable-cell-value.ts";

/**
 * JSON text indented for reading, or the stored text untouched when re-serialising would change
 * it (integers beyond 2^53 lose digits, `1.0` becomes `1`).
 */
export const formatPanelValue = (value: string): { formatted: string; isJson: boolean } => {
  const result = formatJsonCellValue(value);
  if (!result.isJson) return result;
  const isLossless = stripJsonWhitespace(result.formatted) === stripJsonWhitespace(value.trim());
  return isLossless ? result : { formatted: value, isJson: true };
};
