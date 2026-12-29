import { nowInstant } from "@langwatch/time";

import {
  AnalyticsLangyKeyQueryRepository,
  LANGY_KEY_QUERY_CAP,
  type LangyKeyQueryEnd,
  type LangyKeyQueryEntry,
  type LangyKeyQueryRecord,
} from "../analytics-langy-key-query.repository.ts";

const TTL_MS = 24 * 60 * 60 * 1000;

type HeldKey = { entries: Map<string, LangyKeyQueryEntry>; isCapped: boolean; expiresAt: number };

/** The record in one map, for a process without Redis; a key's expiry is read on access. */
export class MemoryAnalyticsLangyKeyQueryRepository extends AnalyticsLangyKeyQueryRepository {
  readonly #now: () => number;
  readonly #keys = new Map<string, HeldKey>();

  private constructor(now: () => number) {
    super();
    this.#now = now;
  }

  static create({
    now = () => nowInstant().epochMilliseconds,
  }: { now?: () => number } = {}): MemoryAnalyticsLangyKeyQueryRepository {
    return new MemoryAnalyticsLangyKeyQueryRepository(now);
  }

  async recordStart({
    apiKeyId,
    queryId,
    startedAt,
  }: {
    apiKeyId: string;
    queryId: string;
    startedAt: number;
  }): Promise<void> {
    this.#record({ apiKeyId, queryId, entry: { state: "started", startedAt } });
  }

  async recordEnd(input: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEnd;
  }): Promise<void> {
    this.#record(input);
  }

  async entriesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryRecord>> {
    return new Map(
      apiKeyIds.map((apiKeyId) => {
        const { entries, isCapped } = this.#live(apiKeyId);
        return [apiKeyId, { entries: [...entries.values()], isCapped }];
      }),
    );
  }

  #record({
    apiKeyId,
    queryId,
    entry,
  }: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEntry;
  }): void {
    const held = this.#live(apiKeyId);
    const isNew = !held.entries.has(queryId);
    if (isNew && held.entries.size >= LANGY_KEY_QUERY_CAP) held.isCapped = true;
    else if (isNew || entry.state !== "started") held.entries.set(queryId, { ...entry });
    this.#keys.set(apiKeyId, { ...held, expiresAt: this.#now() + TTL_MS });
  }

  #live(apiKeyId: string): HeldKey {
    const held = this.#keys.get(apiKeyId);
    return held && held.expiresAt > this.#now()
      ? held
      : { entries: new Map(), isCapped: false, expiresAt: 0 };
  }
}
