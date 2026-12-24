import type { LangyKeyQueryCounts } from "@langwatch/analytics-contract";

/** One recorded query: how it stands, and when it started (epoch ms). */
type RecordedQuery = Readonly<{ state: "started" | "ok" | "failed"; startedAt: number }>;

/**
 * The queries a turn ran: a key's worker may serve a later turn, so only a start inside the
 * window, both ends included, counts. A query still started is unconfirmed.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
export function countQueriesWithin({
  entries,
  from,
  until,
}: {
  entries: readonly RecordedQuery[];
  from: number;
  until: number;
}): LangyKeyQueryCounts {
  const counted = entries.filter(({ startedAt }) => startedAt >= from && startedAt <= until);
  const count = (state: RecordedQuery["state"]) =>
    counted.filter((each) => each.state === state).length;
  return { tried: counted.length, failed: count("failed"), unconfirmed: count("started") };
}
