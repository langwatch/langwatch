/**
 * A Redis at its ceiling refuses every queue write under noeviction, so the pipeline stops. This
 * reports it: an error on entering that state and every few minutes while it lasts, and a gauge.
 * Spec: modules/ops/specs/redis-memory-full.feature.
 */

import { createLogger } from "@langwatch/observability";
import { gauge } from "@langwatch/observability/metrics";
import type { RedisInfo } from "@langwatch/ops-contract";
import { nowInstant } from "@langwatch/time";

import {
  redisMemoryPressure,
  shouldReportRedisFull,
} from "../../../rules/ops-redis-memory.rules.ts";

const logger = createLogger("langwatch:ops:redis-memory");

const REPEAT_MS = 5 * 60_000;
const NEXT_STEP =
  "raise the Redis memory limit (chart: redis.master.resources.limits.memory) or let the backlog drain";

const redisMemoryUsedRatio = gauge({
  name: "langwatch_redis_memory_used_ratio",
  description:
    "Redis used_memory over maxmemory, sampled by the ops metrics collector. Under noeviction Redis refuses writes near 1, which stops every queue.",
});

export class OpsRedisMemoryReportService {
  /** When the last Redis-full error was logged; null while Redis is under its ceiling. */
  private fullReportedAt: number | null = null;

  static create(): OpsRedisMemoryReportService {
    return new OpsRedisMemoryReportService();
  }

  private constructor() {}

  /** Grades one INFO sample against the ceiling and reports what changed. */
  record(redisInfo: RedisInfo): void {
    const { usedMemoryBytes, maxMemoryBytes } = redisInfo;
    if (maxMemoryBytes > 0) redisMemoryUsedRatio.set(usedMemoryBytes / maxMemoryBytes);
    const pressure = redisMemoryPressure({ usedMemoryBytes, maxMemoryBytes });
    const now = nowInstant().epochMilliseconds;
    const lastReportedAt = this.fullReportedAt;
    if (shouldReportRedisFull({ pressure, lastReportedAt, now, repeatMs: REPEAT_MS })) {
      this.fullReportedAt = now;
      logger.error(
        { usedMemoryBytes, maxMemoryBytes, next: NEXT_STEP },
        "Redis is at its memory ceiling and refuses writes: queued jobs cannot be sent and the pipeline stalls",
      );
    }
    if (pressure !== "full" && this.fullReportedAt !== null) {
      this.fullReportedAt = null;
      logger.info({ usedMemoryBytes, maxMemoryBytes }, "Redis is back under its memory ceiling");
    }
  }
}
