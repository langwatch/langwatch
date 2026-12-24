import { nowInstant } from "@langwatch/time";

import {
  AnalyticsLangyKeyQueryRepository,
  type LangyKeyQueryState,
} from "../analytics-langy-key-query.repository.ts";

const TTL_MS = 24 * 60 * 60 * 1000;

/** The record in one map, for a process without Redis; a key's expiry is read on access. */
export class MemoryAnalyticsLangyKeyQueryRepository extends AnalyticsLangyKeyQueryRepository {
  readonly #now: () => number;
  readonly #keys = new Map<
    string,
    { states: Map<string, LangyKeyQueryState>; expiresAt: number }
  >();

  private constructor(now: () => number) {
    super();
    this.#now = now;
  }

  static create({
    now = () => nowInstant().epochMilliseconds,
  }: { now?: () => number } = {}): MemoryAnalyticsLangyKeyQueryRepository {
    return new MemoryAnalyticsLangyKeyQueryRepository(now);
  }

  async recordStart({ apiKeyId, queryId }: { apiKeyId: string; queryId: string }): Promise<void> {
    const states = this.#touch(apiKeyId);
    if (!states.has(queryId)) states.set(queryId, "started");
  }

  async recordEnd({
    apiKeyId,
    queryId,
    state,
  }: {
    apiKeyId: string;
    queryId: string;
    state: Exclude<LangyKeyQueryState, "started">;
  }): Promise<void> {
    this.#touch(apiKeyId).set(queryId, state);
  }

  async statesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryState[]>> {
    return new Map(apiKeyIds.map((apiKeyId) => [apiKeyId, [...this.#live(apiKeyId).values()]]));
  }

  #touch(apiKeyId: string): Map<string, LangyKeyQueryState> {
    const states = this.#live(apiKeyId);
    this.#keys.set(apiKeyId, { states, expiresAt: this.#now() + TTL_MS });
    return states;
  }

  #live(apiKeyId: string): Map<string, LangyKeyQueryState> {
    const held = this.#keys.get(apiKeyId);
    return held && held.expiresAt > this.#now() ? held.states : new Map();
  }
}
