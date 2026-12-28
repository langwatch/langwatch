import type { TextRange } from "./pii-name-rule.rules.ts";

/**
 * Whether one of `ranges` holds a given range whole. The ranges are sorted once and each question
 * is a binary search, so many markers and many names stay far from a scan of every pair.
 */
export function coveringIn(ranges: readonly TextRange[]): (range: TextRange) => boolean {
  const { starts, furthestEnds } = sortedRanges(ranges);
  return ({ start, end }) => (furthestEnds[countUpTo(starts, start) - 1] ?? -1) >= end;
}

/** The `ranges` around a given one: each that overlaps it, in order, and few that do not. */
export function overlappingIn(ranges: readonly TextRange[]): (range: TextRange) => TextRange[] {
  const { sorted, starts, furthestEnds } = sortedRanges(ranges);
  return ({ start, end }) =>
    sorted.slice(countUpTo(furthestEnds, start), countUpTo(starts, end - 1));
}

/** The ranges by start, with the furthest end of each and those before it, which only grows. */
function sortedRanges(ranges: readonly TextRange[]) {
  const sorted = ranges.toSorted((a, b) => a.start - b.start);
  let furthest = -1;
  const furthestEnds = sorted.map(({ end }) => (furthest = Math.max(furthest, end)));
  return { sorted, starts: sorted.map(({ start }) => start), furthestEnds };
}

/** How many of the ascending `values` are `limit` or less. */
function countUpTo(values: readonly number[], limit: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((values[middle] ?? 0) <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}
