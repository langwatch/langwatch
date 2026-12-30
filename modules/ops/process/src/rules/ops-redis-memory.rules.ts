/** How close Redis is to its `maxmemory`, where `noeviction` starts refusing writes. */
export type RedisMemoryPressure = "unbounded" | "ok" | "near" | "full";

/** The share of `maxmemory` the Ops tile turns its warning colour at. */
export const REDIS_MEMORY_NEAR_RATIO = 0.8;
/** Past this share writes that need memory are already being refused. */
export const REDIS_MEMORY_FULL_RATIO = 0.95;

/** `unbounded` when Redis has no ceiling (maxmemory 0), else where used memory sits under it. */
export function redisMemoryPressure({
  usedMemoryBytes,
  maxMemoryBytes,
}: {
  usedMemoryBytes: number;
  maxMemoryBytes: number;
}): RedisMemoryPressure {
  if (maxMemoryBytes <= 0) return "unbounded";
  const ratio = usedMemoryBytes / maxMemoryBytes;
  if (ratio >= REDIS_MEMORY_FULL_RATIO) return "full";
  if (ratio >= REDIS_MEMORY_NEAR_RATIO) return "near";
  return "ok";
}

/** Whether this cycle logs: on entering `full`, then at most every `repeatMs` while it stays. */
export function shouldReportRedisFull({
  pressure,
  lastReportedAt,
  now,
  repeatMs,
}: {
  pressure: RedisMemoryPressure;
  lastReportedAt: number | null;
  now: number;
  repeatMs: number;
}): boolean {
  if (pressure !== "full") return false;
  return lastReportedAt === null || now - lastReportedAt >= repeatMs;
}
