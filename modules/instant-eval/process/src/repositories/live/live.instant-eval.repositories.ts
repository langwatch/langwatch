import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { RedisConnection } from "@langwatch/redis-client";

import { ClickHouseEvalResultsFillRepository } from "../clickhouse/clickhouse.eval-results-fill.repository.ts";
import { ClickHouseInstantEvalRepositories } from "../clickhouse/clickhouse.instant-eval.repositories.ts";
import type { InstantEvalRepositories } from "../instant-eval.repositories.ts";
import { RedisInstantEvalBudgetReservationsRepository } from "../redis/redis.instant-eval-budget-reservations.repository.ts";
import { RedisInstantEvalCancellationRepository } from "../redis/redis.instant-eval-cancellation.repository.ts";
import { RedisInstantEvalPageAttemptsRepository } from "../redis/redis.instant-eval-page-attempts.repository.ts";

/**
 * The live tier: runs and judgements in the routing ClickHouse; the hints, the
 * holds and the failed page attempts in Redis, so every pod sees the same ones.
 */
export class LiveInstantEvalRepositories {
  static readonly requires = ["clickhouse", "redis"] as const;

  static create({
    clickhouse,
    redis,
  }: Readonly<{
    clickhouse: ClickHouseQueryClient;
    redis: RedisConnection;
  }>): InstantEvalRepositories {
    return {
      ...ClickHouseInstantEvalRepositories.create({ clickhouse }),
      evalResultsFill: ClickHouseEvalResultsFillRepository.create({ clickhouse }),
      cancellations: RedisInstantEvalCancellationRepository.create(redis),
      budgetReservations: RedisInstantEvalBudgetReservationsRepository.create({ redis }),
      pageAttempts: RedisInstantEvalPageAttemptsRepository.create({ redis }),
    };
  }
}
