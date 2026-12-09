/** Lines the closed-down preview shows; the code editor holds the rest. */
const PREVIEW_LINES = 5;

const CALL_SIGNATURE = /^\s*def\s+__call__\s*\(/;

/**
 * The slice of a block's code worth previewing: from the `__call__` signature, skipping imports
 * and blank lines above it. A failing line outside that slice moves the slice to sit around it.
 */
export function previewWindow({
  code,
  errorLine,
}: {
  code: string;
  errorLine: number | undefined;
}): { code: string; firstLine: number } {
  const lines = code.split("\n");
  const signature = lines.findIndex((line) => CALL_SIGNATURE.test(line));
  let start = Math.max(signature, 0);
  if (errorLine !== undefined) {
    const at = errorLine - 1;
    if (at < start || at >= start + PREVIEW_LINES) start = Math.max(at - 2, 0);
  }
  return { code: lines.slice(start).join("\n"), firstLine: start + 1 };
}
