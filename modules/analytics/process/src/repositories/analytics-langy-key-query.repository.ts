/** Where one query a Langy session key ran stands: begun, or ended one way or the other. */
export type LangyKeyQueryState = "started" | "ok" | "failed";

/**
 * Each query a Langy session key ran, by the key's id, kept for a day. A start never replaces
 * an end, so a start that arrives late leaves the outcome standing.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
export abstract class AnalyticsLangyKeyQueryRepository {
  abstract recordStart(input: { apiKeyId: string; queryId: string }): Promise<void>;

  abstract recordEnd(input: {
    apiKeyId: string;
    queryId: string;
    state: Exclude<LangyKeyQueryState, "started">;
  }): Promise<void>;

  /** Every recorded query's state, per key id; a key with none answers an empty list. */
  abstract statesOf(input: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryState[]>>;
}
