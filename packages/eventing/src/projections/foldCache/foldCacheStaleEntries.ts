import { nowEpochMs } from "@langwatch/time";

/** A connection's keys whose cached entry is older than the durable row, oldest mark first. */
const staleUntilMs = new WeakMap<object, Map<string, number>>();

/**
 * Marks an entry whose replacement Redis refused after the durable write. Readers outside the fold
 * do not use it in this process until it expires, is written again or a replay drops it. The fold
 * still does: the entry records which events it holds, and may be the only copy of its state.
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
