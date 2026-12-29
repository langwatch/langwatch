import type { StoreClients } from "@langwatch/process-stores/members";

import {
  AnalyticsLangyKeyQueryRepository,
  LANGY_KEY_QUERY_CAP,
  langyKeyQueryEntrySchema,
  type LangyKeyQueryEnd,
  type LangyKeyQueryEntry,
  type LangyKeyQueryRecord,
} from "../analytics-langy-key-query.repository.ts";

const TTL_SECONDS = 24 * 60 * 60;
/** The hash field that marks a capped key; no query id reads like it. */
const CAPPED_FIELD = "capped";

/**
 * Counts and writes in one step, so queries racing for the last place cannot pass the cap. The
 * marker is only set on a full hash, so counting it as a field changes nothing.
 */
const RECORD_SCRIPT =
  "local isNew = redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0\n" +
  "if isNew and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[4]) then\n" +
  "  redis.call('HSET', KEYS[1], ARGV[5], '1')\n" +
  "elseif isNew or ARGV[3] ~= 'started' then\n" +
  "  redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])\n" +
  "end\n" +
  "return redis.call('EXPIRE', KEYS[1], ARGV[6])";

/** Only what the record calls. */
export type AnalyticsLangyKeyQueryRedis = Pick<StoreClients["redis"], "eval" | "hgetall">;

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

  recordStart({
    apiKeyId,
    queryId,
    startedAt,
  }: {
    apiKeyId: string;
    queryId: string;
    startedAt: number;
  }): Promise<void> {
    return this.#record({ apiKeyId, queryId, entry: { state: "started", startedAt } });
  }

  recordEnd(input: { apiKeyId: string; queryId: string; entry: LangyKeyQueryEnd }): Promise<void> {
    return this.#record(input);
  }

  async entriesOf({
    apiKeyIds,
  }: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryRecord>> {
    const hashes = await Promise.all(
      apiKeyIds.map((apiKeyId) => this.redis.hgetall(langyKeyQueriesKey(apiKeyId))),
    );
    return new Map(
      apiKeyIds.map((apiKeyId, index) => {
        const { [CAPPED_FIELD]: capped, ...queries } = hashes[index] ?? {};
        return [
          apiKeyId,
          { entries: Object.values(queries).flatMap(entryOf), isCapped: capped !== undefined },
        ];
      }),
    );
  }

  async #record({
    apiKeyId,
    queryId,
    entry,
  }: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEntry;
  }): Promise<void> {
    await this.redis.eval(
      RECORD_SCRIPT,
      1,
      langyKeyQueriesKey(apiKeyId),
      queryId,
      JSON.stringify(entry),
      entry.state,
      LANGY_KEY_QUERY_CAP,
      CAPPED_FIELD,
      TTL_SECONDS,
    );
  }
}

function entryOf(value: string): LangyKeyQueryEntry[] {
  try {
    const parsed = langyKeyQueryEntrySchema.safeParse(JSON.parse(value));
    return parsed.success ? [parsed.data] : [];
  } catch {
    return [];
  }
}
