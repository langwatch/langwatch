import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";

import { formatScore } from "./experiment-list-format.ts";
import type { ListMetric } from "./experiment-list-metrics.ts";
import {
  decidedItems,
  hasTooFewItems,
  isTied,
  MIN_DECIDED_ITEMS_TO_CALL,
  type RankedTarget,
} from "./experiment-list-target-ranking.ts";
import { sum, type TargetResult } from "./experiment-list-targets.ts";

/** "2.1 pt ahead" / "0.4 pt behind" for a gap between two targets of one run. */
export const describeGap = (delta: number): string =>
  Math.abs(delta).toFixed(1) === "0.0"
    ? "tied"
    : `${Math.abs(delta).toFixed(1)} pt ${delta > 0 ? "ahead" : "behind"}`;

/**
 * The one line above the target table when the top is a tie, else undefined. Only the tied
 * leaders can be too thin to call: a thin target further down did not cause the tie.
 */
export function tieNoteOf({
  ranked,
  metric,
}: {
  ranked: RankedTarget[];
  metric: ListMetric;
}): { lead: string; rest: string } | undefined {
  const tied = ranked.filter((entry) => entry.rank === 1);
  const leaders = tied.length;
  if (leaders < 2) return undefined;
  if (tied.some(({ target }) => decidedItems({ target, metric }) < MIN_DECIDED_ITEMS_TO_CALL)) {
    return {
      lead: "Too few items to call a winner:",
      rest: `a target needs at least ${MIN_DECIDED_ITEMS_TO_CALL} scored items.`,
    };
  }
  const who = leaders === ranked.length ? `all ${leaders}` : `the top ${leaders}`;
  return {
    lead: "No clear winner:",
    rest: `${who} within noise (gaps inside the 95% interval).`,
  };
}

/** The gap between two targets: flagged as within noise, or as too thin to call, when it is. */
export function gapOf({
  a,
  b,
  metric,
  delta,
}: {
  a: TargetResult;
  b: TargetResult;
  metric: ListMetric;
  delta: number;
}): { text: string; ahead: boolean; inNoise: boolean } {
  const inNoise = isTied({ a, b, metric });
  const text = inNoise
    ? `${describeGap(delta)}, ${hasTooFewItems({ a, b, metric }) ? "too few items" : "within noise"}`
    : describeGap(delta);
  return { text, ahead: delta > 0, inNoise };
}

/** The raw gap between two averaged scores. No direction is stored, so it is never green or red. */
export function scoreGapOf({ delta }: { delta: number }): string {
  const size = formatScore(Math.abs(delta));
  return Number(size.replace(/,/g, "")) === 0
    ? "same"
    : `${size} ${delta > 0 ? "higher" : "lower"}`;
}

/**
 * Whether every item of the run, named after a target or not, costs more than the run itself.
 * The run's own cost leaves out cells carried over from earlier runs, which the items keep.
 */
export function costsExceedRun({
  run,
  runCostUsd,
}: {
  run: ExperimentRunWithItems;
  runCostUsd: number | undefined;
}): boolean {
  const summed = sum([...run.dataset, ...run.evaluations].map((item) => item.cost ?? 0));
  const own = runCostUsd ?? 0;
  return summed > own + 1e-6 + own * 1e-6;
}
