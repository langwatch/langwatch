import type { StoreClients } from "@langwatch/process-stores/members";

import {
  AnalyticsLangyKeyQueryRepository,
  langyKeyQueryEntrySchema,
  type LangyKeyQueryEnd,
  type LangyKeyQueryEntry,
} from "../analytics-langy-key-query.repository.ts";

const TTL_SECONDS = 24 * 60 * 60;

/** Only what the record calls. */
export type AnalyticsLangyKeyQueryRedis = Pick<StoreClients["redis"], "multi" | "hgetall">;

/** The braces are a hash tag: one key's queries stay on one slot of a cluster. */
function langyKeyQueriesKey(apiKeyId: string): string {
  return `analytics:langy-key-queries:{${apiKeyId}}`;
}

/** One hash per key in the deployment's Redis: query id to its entry, as JSON. */
export class RedisAnalyticsLangyKeyQueryRepository extends AnalyticsLangyKeyQueryRepository {
  private constructor(private readonly redis: AnalyticsLangyKeyQueryRedis) {
    super();
  }

  static create({
    redis,
  }: {
    redis: AnalyticsLangyKeyQueryRedis;
  }): RedisAnalyticsLangyKeyQueryRepository {
    return new RedisAnalyticsLangyKeyQueryRepository(redis);
  }

  async recordStart(input: {
    apiKeyId: string;
    queryId: string;
    startedAt: number;
  }): Promise<void> {
    const key = langyKeyQueriesKey(input.apiKeyId);
    const entry = JSON.stringify({ state: "started", startedAt: input.startedAt });
    raiseRefused(
      await this.redis.multi().hsetnx(key, input.queryId, entry).expire(key, TTL_SECONDS).exec(),
    );
  }

  async recordEnd(input: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEnd;
  }): Promise<void> {
    const key = langyKeyQueriesKey(input.apiKeyId);
    const entry = JSON.stringify(input.entry);
    raiseRefused(
      await this.redis.multi().hset(key, input.queryId, entry).expire(key, TTL_SECONDS).exec(),
    );
  }

  async entriesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryEntry[]>> {
    const hashes = await Promise.all(
      apiKeyIds.map((apiKeyId) => this.redis.hgetall(langyKeyQueriesKey(apiKeyId))),
    );
    return new Map(
      apiKeyIds.map((apiKeyId, index) => [
        apiKeyId,
        Object.values(hashes[index] ?? {}).flatMap(entryOf),
      ]),
    );
  }
}

/** A transaction answers each command's error in place; the first one is the write's. */
function raiseRefused(results: [Error | null, unknown][] | null): void {
  const refused = results?.find(([error]) => error)?.[0];
  if (refused) throw refused;
}

function entryOf(value: string): LangyKeyQueryEntry[] {
  try {
    const parsed = langyKeyQueryEntrySchema.safeParse(JSON.parse(value));
    return parsed.success ? [parsed.data] : [];
  } catch {
    return [];
  }
}
