import type { StoreClients } from "@langwatch/process-stores/members";

import {
  AnalyticsLangyKeyQueryRepository,
  type LangyKeyQueryState,
} from "../analytics-langy-key-query.repository.ts";

const TTL_SECONDS = 24 * 60 * 60;

/** Only what the record calls. */
export type AnalyticsLangyKeyQueryRedis = Pick<
  StoreClients["redis"],
  "hsetnx" | "hset" | "expire" | "hgetall"
>;

/** The braces are a hash tag: one key's queries stay on one slot of a cluster. */
function langyKeyQueriesKey(apiKeyId: string): string {
  return `analytics:langy-key-queries:{${apiKeyId}}`;
}

/** One hash per key in the deployment's Redis: query id to its state. */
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

  async recordStart({ apiKeyId, queryId }: { apiKeyId: string; queryId: string }): Promise<void> {
    const key = langyKeyQueriesKey(apiKeyId);
    await this.redis.hsetnx(key, queryId, "started");
    await this.redis.expire(key, TTL_SECONDS);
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
    const key = langyKeyQueriesKey(apiKeyId);
    await this.redis.hset(key, queryId, state);
    await this.redis.expire(key, TTL_SECONDS);
  }

  async statesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryState[]>> {
    const hashes = await Promise.all(
      apiKeyIds.map((apiKeyId) => this.redis.hgetall(langyKeyQueriesKey(apiKeyId))),
    );
    return new Map(
      apiKeyIds.map((apiKeyId, index) => [
        apiKeyId,
        Object.values(hashes[index] ?? {}).filter(isState),
      ]),
    );
  }
}

function isState(value: string): value is LangyKeyQueryState {
  return value === "started" || value === "ok" || value === "failed";
}
