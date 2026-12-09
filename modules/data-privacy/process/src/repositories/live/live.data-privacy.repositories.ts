import type { RedisConnection } from "@langwatch/redis-client";

import type { DataPrivacyRepositories } from "../data-privacy.repositories.ts";
import { PostgresDataPrivacyRepositories } from "../prisma/prisma.data-privacy.repositories.ts";
import { RedisPiiPieceAnswerRepository } from "../redis/redis.pii-piece-answer.repository.ts";

/** The Postgres half's own input, so the generated client is named only under `prisma/`. */
type PostgresInput = Parameters<typeof PostgresDataPrivacyRepositories.create>[0];

/**
 * data-privacy's live stores: the policy rows and outcomes in Postgres, and in Redis the PII
 * model's answers for pieces it already checked, which every process shares (ADR-213 v3).
 */
export class LiveDataPrivacyRepositories {
  static readonly requires = ["prisma", "redis"] as const;
  static readonly repositories = PostgresDataPrivacyRepositories.repositories;

  static create({
    prisma,
    redis,
  }: {
    prisma: PostgresInput["prisma"];
    redis: RedisConnection;
  }): DataPrivacyRepositories {
    return {
      ...PostgresDataPrivacyRepositories.create({ prisma }),
      pieceAnswers: RedisPiiPieceAnswerRepository.create({ redis }),
    };
  }
}
