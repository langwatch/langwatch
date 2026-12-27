import { createLogger } from "@langwatch/observability";
import type { Cluster, Redis } from "ioredis";

import { incrementEsFoldCacheRedisError } from "../../metrics.ts";
import { decodeFoldCacheEntry } from "./foldCacheEntry.ts";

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
 * The state a fold last cached, for a reader outside the fold: none when it is not cached or
 * cannot be read, so the caller asks the durable store. The fold writes that store first.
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
  try {
    const raw = await redis.get(foldCacheKey(entry));
    return raw === null ? [] : [decodeFoldCacheEntry<State>(raw).state];
  } catch (error) {
    incrementEsFoldCacheRedisError(entry.keyPrefix, "get");
    logger.warn({ ...entry, error }, "Fold cache read failed; the durable store answers");
    return [];
  }
}
