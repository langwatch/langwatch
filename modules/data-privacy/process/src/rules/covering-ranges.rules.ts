import type { TextRange } from "./pii-name-rule.rules.ts";

/**
 * Whether one of `ranges` holds a given range whole. The ranges are sorted once and each question
 * is a binary search, so many markers and many names stay far from a scan of every pair.
 */
export function coveringIn(ranges: readonly TextRange[]): (range: TextRange) => boolean {
  const sorted = ranges.toSorted((a, b) => a.start - b.start);
  let furthest = -1;
  const furthestEnds = sorted.map(({ end }) => (furthest = Math.max(furthest, end)));
  return ({ start, end }) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((sorted[middle]?.start ?? 0) <= start) low = middle + 1;
      else high = middle;
    }
    return (furthestEnds[low - 1] ?? -1) >= end;
  };
}
