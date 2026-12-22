/**
 * What `pii.readAround` in compare mode records beside today's redaction: counts, no text.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { TextRange } from "./pii-name-rule.rules.ts";
import { mergedRanges } from "./pii-read-around.rules.ts";

export type PiiMaskComparison = Readonly<{
  /** Ranges the current redaction masks that the patterns mask too, at least in part. */
  both: number;
  onlyCurrent: number;
  onlyPatterns: number;
}>;

export function comparedMasks({
  current,
  patterns,
}: {
  current: readonly TextRange[];
  patterns: readonly TextRange[];
}): PiiMaskComparison {
  const now = mergedRanges(current);
  const next = mergedRanges(patterns);
  const both = countTouching({ ranges: now, others: next });
  return {
    both,
    onlyCurrent: now.length - both,
    onlyPatterns: next.length - countTouching({ ranges: next, others: now }),
  };
}

/** How many of `ranges` share a character with one of `others`; both in order, in one pass. */
function countTouching({
  ranges,
  others,
}: {
  ranges: readonly TextRange[];
  others: readonly TextRange[];
}): number {
  let at = 0;
  let touching = 0;
  for (const range of ranges) {
    while ((others[at]?.end ?? Number.POSITIVE_INFINITY) <= range.start) at += 1;
    if ((others[at]?.start ?? Number.POSITIVE_INFINITY) < range.end) touching += 1;
  }
  return touching;
}
