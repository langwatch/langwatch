import type { ListMetric } from "./experiment-list-metrics.ts";
import { targetValue, type TargetResult } from "./experiment-list-targets.ts";

/** Fewer decided items than this on either side and no winner is called. */
export const MIN_DECIDED_ITEMS_TO_CALL = 10;

/** Items a target passed or failed on this metric. */
export function decidedItems({
  target,
  metric,
}: {
  target: TargetResult;
  metric: ListMetric;
}): number {
  const tally = target.evaluators[metric.evaluatorId];
  return tally ? tally.passed + tally.failed : 0;
}

/** Either side has too few decided items for a gap to mean anything. */
export const hasTooFewItems = ({
  a,
  b,
  metric,
}: {
  a: TargetResult;
  b: TargetResult;
  metric: ListMetric;
}): boolean =>
  decidedItems({ target: a, metric }) < MIN_DECIDED_ITEMS_TO_CALL ||
  decidedItems({ target: b, metric }) < MIN_DECIDED_ITEMS_TO_CALL;

/**
 * Two pass rates are tied when either side has too few decided items, or the gap sits inside the
 * 95% interval of the difference (two independent proportions over the decided items). A 0.2 pt
 * lead on 1,000 items is noise; 5/5 against 0/5 is too little to call.
 */
export function isTied({
  a,
  b,
  metric,
}: {
  a: TargetResult;
  b: TargetResult;
  metric: ListMetric;
}): boolean {
  if (hasTooFewItems({ a, b, metric })) return true;
  const pa = (targetValue({ target: a, metric }) ?? 0) / 100;
  const pb = (targetValue({ target: b, metric }) ?? 0) / 100;
  const standardError = Math.sqrt(
    (pa * (1 - pa)) / Math.max(decidedItems({ target: a, metric }), 1) +
      (pb * (1 - pb)) / Math.max(decidedItems({ target: b, metric }), 1),
  );
  // Identical rates are tied, also at 0% and 100% where the standard error is zero. Differing
  // rates with a zero error over enough items (100% against 0%) are a real gap.
  return pa === pb || Math.abs(pa - pb) < 1.96 * standardError;
}

export type RankedTarget = { target: TargetResult; value: number; rank: number };

/**
 * Targets best first on a pass rate. Every target tied with the leader shares rank 1; the rest
 * rank by position, equal values sharing a rank. Score metrics are only ordered, never ranked
 * (no better direction is stored), so every target carries rank 0.
 */
export function rankTargets({
  targets,
  metric,
}: {
  targets: TargetResult[];
  metric: ListMetric;
}): RankedTarget[] {
  const scored = targets
    .flatMap((target) => {
      const value = targetValue({ target, metric });
      return value === undefined ? [] : [{ target, value }];
    })
    .toSorted((a, b) => b.value - a.value);
  if (metric.kind === "score") return scored.map((entry) => ({ ...entry, rank: 0 }));
  const ranks: RankedTarget[] = [];
  for (const [index, entry] of scored.entries()) {
    ranks.push({
      ...entry,
      rank: rankOf({ entry, index, scored, previous: ranks[index - 1], metric }),
    });
  }
  return ranks;
}

function rankOf({
  entry,
  index,
  scored,
  previous,
  metric,
}: {
  entry: { target: TargetResult; value: number };
  index: number;
  scored: { target: TargetResult; value: number }[];
  previous: RankedTarget | undefined;
  metric: ListMetric;
}): number {
  const leader = scored[0];
  if (leader && entry === leader) return 1;
  // A thin target is never crowned beside a leader that has enough items to stand on.
  const thin = (target: TargetResult) =>
    decidedItems({ target, metric }) < MIN_DECIDED_ITEMS_TO_CALL;
  const crownable = leader && (!thin(entry.target) || thin(leader.target));
  if (leader && crownable && isTied({ a: entry.target, b: leader.target, metric })) return 1;
  // A thin target does not inherit the leaders' rank from an equal value.
  if (previous && previous.value === entry.value && (previous.rank !== 1 || crownable)) {
    return previous.rank;
  }
  return index + 1;
}
