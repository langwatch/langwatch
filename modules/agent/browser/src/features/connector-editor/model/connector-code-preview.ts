/** Lines the closed-down preview shows; the code editor holds the rest. */
const PREVIEW_LINES = 5;

const CALL_SIGNATURE = /^\s*def\s+__call__\s*\(/;

type PreviewWindow = {
  code: string;
  /** The gutter number of the window's first line. */
  firstLine: number;
  /** Lines of the block cut off above and below the window. */
  hiddenAbove: number;
  hiddenBelow: number;
};

/**
 * The slice of a block's code worth previewing: PREVIEW_LINES from the `__call__` signature,
 * skipping imports and blank lines above it. A failing line outside that slice moves the slice to
 * sit around it. `showAbove` / `showBelow` open the hidden side up to the whole block.
 */
export function previewWindow({
  code,
  errorLine,
  showAbove = false,
  showBelow = false,
}: {
  code: string;
  errorLine: number | undefined;
  showAbove?: boolean;
  showBelow?: boolean;
}): PreviewWindow {
  // Trailing newlines are not lines the reader could expand into.
  const lines = code.replace(/\n+$/, "").split("\n");
  const signature = lines.findIndex((line) => CALL_SIGNATURE.test(line));
  let start = Math.max(signature, 0);
  if (errorLine !== undefined) {
    const at = errorLine - 1;
    if (at < start || at >= start + PREVIEW_LINES) start = Math.max(at - 2, 0);
  }
  const from = showAbove ? 0 : start;
  const to = showBelow ? lines.length : Math.min(start + PREVIEW_LINES, lines.length);
  return {
    code: lines.slice(from, to).join("\n"),
    firstLine: from + 1,
    hiddenAbove: from,
    hiddenBelow: lines.length - to,
  };
}

/** "Show 1 line above" / "Show 4 lines above": the text of an expand row. */
export function expandLabel({ hidden, side }: { hidden: number; side: "above" | "below" }): string {
  const noun = hidden === 1 ? "line" : "lines";
  return side === "above" ? `Show ${hidden} ${noun} above` : `Show ${hidden} more ${noun}`;
}
