import type { RedisConnection } from "@langwatch/redis-client";

import type { MonitorRepositories } from "../monitor.repositories.ts";
import { PostgresMonitorRepositories } from "../prisma/prisma.monitor.repositories.ts";
import { RedisEvaluatorSuggestionCacheRepository } from "../redis/redis.evaluator-suggestion-cache.repository.ts";

/** Monitor's live stores: its rows in Prisma, a project's suggested evaluators in Redis. */
export class LiveMonitorRepositories {
  static readonly requires = ["prisma", "redis"] as const;
  static readonly repositories = PostgresMonitorRepositories.repositories;

  static create({
    prisma,
    redis,
  }: {
    prisma: Parameters<typeof PostgresMonitorRepositories.create>[0]["prisma"];
    redis: RedisConnection;
  }): MonitorRepositories {
    return {
      ...PostgresMonitorRepositories.create({ prisma }),
      suggestionCache: RedisEvaluatorSuggestionCacheRepository.create({ redis }),
    };
  }
}
