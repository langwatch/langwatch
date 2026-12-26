import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { EvaluationServerConfig } from "@langwatch/evaluation-contract";
import type { ObjectStorage } from "@langwatch/process-stores";
import type { RedisConnection } from "@langwatch/redis-client";

import { ClickHouseEvaluationBacktestRowRepository } from "../clickhouse/clickhouse.evaluation-backtest-row.repository.ts";
import { ClickHouseEvaluationBacktestRunRepository } from "../clickhouse/clickhouse.evaluation-backtest-run.repository.ts";
import { ClickHouseEvaluationSession } from "../clickhouse/clickhouse.evaluation-session.store.ts";
import type { EvaluationClickHouseResolver } from "../clickhouse/clickhouse.evaluation-session.store.ts";
import { ClickHouseEvaluationStoredErrorRepository } from "../clickhouse/clickhouse.evaluation-stored-error.repository.ts";
import { ClickHouseEvaluationStoredSizeRepository } from "../clickhouse/clickhouse.evaluation-stored-size.repository.ts";
import { ClickHouseEvaluationStuckRunRepository } from "../clickhouse/evaluation-stuck-run.repository.ts";
import { ClickHouseEvaluationRepository } from "../clickhouse/evaluation.repository.ts";
import { ClickHouseMonitorPerformanceRepository } from "../clickhouse/monitor-performance.repository.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../clickhouse/online-evaluation-results.repository.ts";
import type { EvaluationRepositories } from "../evaluation.repositories.ts";
import { ObjectStorageEvaluationInputRepository } from "../object-storage/object-storage.evaluation-input.repository.ts";
import { ObjectStorageEvaluationLangevalsStagingRepository } from "../object-storage/object-storage.evaluation-langevals-staging.repository.ts";
import { PostgresEvaluationRepositories } from "../prisma/prisma.evaluation.repositories.ts";
import { RedisEvaluationAnalyticsFoldCacheRepository } from "../redis/redis.evaluation-analytics-fold-cache.repository.ts";
import { RedisEvaluationConversationMarkRepository } from "../redis/redis.evaluation-conversation-mark.repository.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../redis/redis.evaluation-microbatch-queue.repository.ts";
import { RedisMonitorErrorRateRepository } from "../redis/redis.monitor-error-rate.repository.ts";
import { RedisOnlineEvaluationEstimateCacheRepository } from "../redis/redis.online-evaluation-estimate-cache.repository.ts";

/**
 * Evaluation's live stores: the cost ledger in Prisma, run history and the
 * trend in ClickHouse, the analytics fold's cache in Redis, oversized inputs
 * in object storage, and so are the payloads staged for langevals.
 */
export class LiveEvaluationRepositories {
  static readonly requires = ["prisma", "clickhouse", "redis", "objectStorage"] as const;
  static readonly repositories = PostgresEvaluationRepositories.repositories;

  static create({
    prisma,
    clickhouse,
    redis,
    objectStorage,
    config,
  }: {
    prisma: Parameters<typeof PostgresEvaluationRepositories.create>[0]["prisma"];
    clickhouse: ClickHouseQueryClient;
    redis: RedisConnection;
    objectStorage: ObjectStorage;
    config: Pick<EvaluationServerConfig, "foldCacheTtlSeconds">;
  }): EvaluationRepositories {
    const resolveClient: EvaluationClickHouseResolver = (tenantId) =>
      Promise.resolve(new ClickHouseEvaluationSession(clickhouse, tenantId));

    return {
      ...PostgresEvaluationRepositories.create({ prisma }),
      runs: ClickHouseEvaluationRepository.create({
        resolveClient,
        resolveQueryClient: async () => clickhouse,
      }),
      monitorPerformance: ClickHouseMonitorPerformanceRepository.create({
        resolveClient,
        resolveQueryClient: async () => clickhouse,
        privateOrganizations: () => [...clickhouse.privateRoutes().keys()],
      }),
      analyticsFoldCache: RedisEvaluationAnalyticsFoldCacheRepository.create({
        redis,
        ttlSeconds: config.foldCacheTtlSeconds,
      }),
      monitorErrorRates: RedisMonitorErrorRateRepository.create({ redis }),
      microbatchQueue: RedisEvaluationMicrobatchQueueRepository.create({ redis }),
      conversationMarks: RedisEvaluationConversationMarkRepository.create({ redis }),
      estimateCache: RedisOnlineEvaluationEstimateCacheRepository.create({ redis }),
      onlineResults: ClickHouseOnlineEvaluationResultsRepository.create({
        resolveClient,
        resolveQueryClient: async () => clickhouse,
      }),
      storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
        client: clickhouse,
        privateOrganizations: () => [...clickhouse.privateRoutes().keys()],
      }),
      backtestRuns: ClickHouseEvaluationBacktestRunRepository.create({ resolveClient }),
      backtestRows: ClickHouseEvaluationBacktestRowRepository.create({
        resolveClient,
        resolveQueryClient: async () => clickhouse,
      }),
      stuckRuns: ClickHouseEvaluationStuckRunRepository.create({
        resolveClient,
        privateOrganizations: () => [...clickhouse.privateRoutes().keys()],
      }),
      storedSizes: ClickHouseEvaluationStoredSizeRepository.create({ clickhouse }),
      inputs: ObjectStorageEvaluationInputRepository.create({ objectStorage }),
      langevalsStaging: ObjectStorageEvaluationLangevalsStagingRepository.create({ objectStorage }),
    };
  }
}
