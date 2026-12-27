import { createLogger } from "@langwatch/observability";
import type { Cluster, Redis } from "ioredis";

import { incrementEsFoldCacheRedisError } from "../../metrics.ts";
import { decodeFoldCacheEntry } from "./foldCacheEntry.ts";
import { isFoldCacheEntryStale } from "./foldCacheStaleEntries.ts";

const logger = createLogger("langwatch:event-sourcing:fold-cache-read");

/** Where a fold's state is cached: one key per projection, tenant and aggregate. */
export function foldCacheKey({
  keyPrefix,
  tenantId,
  aggregateId,
}: {
  keyPrefix: string;
  tenantId: string;
  aggregateId: string;
}): string {
  return `fold:${keyPrefix}:${tenantId}:${aggregateId}`;
}

/**
 * The state a fold last cached, for a reader outside the fold: none when it is not cached, cannot
 * be read, or this process knows that it is older than the row. The caller then asks the durable
 * store. Another process can still answer an older state until the entry expires.
 */
export async function findCachedFoldState<State>({
  redis,
  ...entry
}: {
  redis: Pick<Redis | Cluster, "get">;
  keyPrefix: string;
  tenantId: string;
  aggregateId: string;
}): Promise<State[]> {
  const key = foldCacheKey(entry);
  if (isFoldCacheEntryStale({ redis, key })) return [];
  try {
    const raw = await redis.get(key);
    return raw === null ? [] : [decodeFoldCacheEntry<State>(raw).state];
  } catch (error) {
    incrementEsFoldCacheRedisError(entry.keyPrefix, "get");
    logger.warn({ ...entry, error }, "Fold cache read failed; the durable store answers");
    return [];
  }
}
