import type { InsightTurnSource } from "@langwatch/insight-contract";

const byKey = ([a]: [string, string], [b]: [string, string]): number =>
  a < b ? -1 : Number(a > b);

/**
 * One text per turn source, equal exactly when kind and every ref value are: the ref sorted by
 * key, so two writers' key orders give one source. @see modules/insight/adrs/006-team-feed.md
 */
export function insightTurnSourceKey(turnSource: InsightTurnSource): string {
  return JSON.stringify([turnSource.kind, Object.entries(turnSource.ref).toSorted(byKey)]);
}
