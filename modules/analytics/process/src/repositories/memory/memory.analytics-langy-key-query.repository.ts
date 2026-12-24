import { nowInstant } from "@langwatch/time";

import {
  AnalyticsLangyKeyQueryRepository,
  type LangyKeyQueryEnd,
  type LangyKeyQueryEntry,
} from "../analytics-langy-key-query.repository.ts";

const TTL_MS = 24 * 60 * 60 * 1000;

/** The record in one map, for a process without Redis; a key's expiry is read on access. */
export class MemoryAnalyticsLangyKeyQueryRepository extends AnalyticsLangyKeyQueryRepository {
  readonly #now: () => number;
  readonly #keys = new Map<
    string,
    { entries: Map<string, LangyKeyQueryEntry>; expiresAt: number }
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

  async recordStart(input: {
    apiKeyId: string;
    queryId: string;
    startedAt: number;
  }): Promise<void> {
    const entries = this.#touch(input.apiKeyId);
    if (!entries.has(input.queryId)) {
      entries.set(input.queryId, { state: "started", startedAt: input.startedAt });
    }
  }

  async recordEnd(input: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEnd;
  }): Promise<void> {
    this.#touch(input.apiKeyId).set(input.queryId, { ...input.entry });
  }

  async entriesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryEntry[]>> {
    return new Map(apiKeyIds.map((apiKeyId) => [apiKeyId, [...this.#live(apiKeyId).values()]]));
  }

  #touch(apiKeyId: string): Map<string, LangyKeyQueryEntry> {
    const entries = this.#live(apiKeyId);
    this.#keys.set(apiKeyId, { entries, expiresAt: this.#now() + TTL_MS });
    return entries;
  }

  #live(apiKeyId: string): Map<string, LangyKeyQueryEntry> {
    const held = this.#keys.get(apiKeyId);
    return held && held.expiresAt > this.#now() ? held.entries : new Map();
  }
}
