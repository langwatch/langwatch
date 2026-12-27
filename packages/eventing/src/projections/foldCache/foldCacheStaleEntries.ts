import { nowEpochMs } from "@langwatch/time";

/** A connection's keys whose cached entry is older than the durable row, oldest mark first. */
const staleUntilMs = new WeakMap<object, Map<string, number>>();

/**
 * Marks an entry a newer durable write could neither replace nor drop. This process then reads the
 * key as not cached until the entry expires, is dropped, or is written again.
 */
export function markFoldCacheEntryStale({
  redis,
  key,
  ttlSeconds,
}: {
  redis: object;
  key: string;
  ttlSeconds: number;
}): void {
  const keys = staleUntilMs.get(redis) ?? new Map<string, number>();
  staleUntilMs.set(redis, keys);
  const now = nowEpochMs();
  for (const [marked, untilMs] of keys) {
    if (untilMs > now) break;
    keys.delete(marked);
  }
  keys.delete(key);
  keys.set(key, now + ttlSeconds * 1000);
}

export function clearStaleFoldCacheEntry({ redis, key }: { redis: object; key: string }): void {
  staleUntilMs.get(redis)?.delete(key);
}

export function isFoldCacheEntryStale({ redis, key }: { redis: object; key: string }): boolean {
  const untilMs = staleUntilMs.get(redis)?.get(key);
  return untilMs !== undefined && untilMs > nowEpochMs();
}
