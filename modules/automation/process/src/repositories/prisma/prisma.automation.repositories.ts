import { PrismaProcessStore } from "@langwatch/eventing/server";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { RedisConnection } from "@langwatch/redis-client";
import { nowInstant } from "@langwatch/time";

import type { AutomationClock, AutomationRepositories } from "../automation.repositories.ts";
import { RedisAutomationCallCounterRepository } from "../redis/redis.automation-call-counter.repository.ts";
import { RedisAutomationContainmentClaimRepository } from "../redis/redis.automation-containment-claim.repository.ts";
import { RedisAutomationEmailCapRepository } from "../redis/redis.automation-email-cap.repository.ts";
import { RedisAutomationMicrobatchQueueRepository } from "../redis/redis.automation-microbatch-queue.repository.ts";
import { RedisAutomationPersistCapRepository } from "../redis/redis.automation-persist-cap.repository.ts";
import type { TriggerSecretCipher } from "../trigger.repository.ts";
import { PrismaCustomGraphRepository } from "./prisma.custom-graph.repository.ts";
import { PrismaEmailSuppressionNameRepository } from "./prisma.email-suppression-name.repository.ts";
import { PrismaEmailSuppressionRepository } from "./prisma.email-suppression.repository.ts";
import { PrismaGraphTriggerSentRepository } from "./prisma.graph-trigger-sent.repository.ts";
import { PrismaTriggerFireHistoryRepository } from "./prisma.trigger-fire-history.repository.ts";
import { PrismaTriggerLatestEvaluationRepository } from "./prisma.trigger-latest-evaluation.repository.ts";
import { PrismaTriggerQueryRefusalRepository } from "./prisma.trigger-query-refusal.repository.ts";
import { PrismaTriggerSentCensusRepository } from "./prisma.trigger-sent-census.repository.ts";
import { PrismaTriggerSentRetentionRepository } from "./prisma.trigger-sent-retention.repository.ts";
import { PrismaTriggerRepository } from "./prisma.trigger.repository.ts";
import { PrismaValueAlertIncidentRepository } from "./prisma.value-alert-incident.repository.ts";

/**
 * The live tier. Every automation row lives in one database; the Instant
 * clock trigger rows stamp `lastRunAt` from needs no process information,
 * so the tier builds its own rather than demanding a member.
 */
export class PostgresAutomationRepositories {
  static readonly requires = ["prisma", "redis", "encryption"] as const;

  static create(
    members: Readonly<{
      prisma: PrismaClient;
      redis: RedisConnection;
      encryption: TriggerSecretCipher;
    }>,
  ): AutomationRepositories {
    const database = members.prisma;
    const clock: AutomationClock = { now: () => nowInstant() };

    return {
      triggers: PrismaTriggerRepository.create(database, clock, members.encryption),
      queryRefusals: PrismaTriggerQueryRefusalRepository.create(database, clock),
      history: PrismaTriggerFireHistoryRepository.create(database),
      latestEvaluations: PrismaTriggerLatestEvaluationRepository.create(database),
      suppressions: PrismaEmailSuppressionRepository.create(database),
      names: PrismaEmailSuppressionNameRepository.create(database),
      customGraphs: PrismaCustomGraphRepository.create(database),
      graphTriggerSent: PrismaGraphTriggerSentRepository.create(database),
      valueAlertIncidents: PrismaValueAlertIncidentRepository.create(database),
      triggerSentRetention: PrismaTriggerSentRetentionRepository.create(database),
      triggerSentCensus: PrismaTriggerSentCensusRepository.create(database),
      persistCaps: RedisAutomationPersistCapRepository.create({ connection: members.redis }),
      notifyCaps: RedisAutomationPersistCapRepository.create({
        connection: members.redis,
        namespace: "notify-cap",
      }),
      callCounter: RedisAutomationCallCounterRepository.create({ connection: members.redis }),
      containmentClaims: RedisAutomationContainmentClaimRepository.create({
        connection: members.redis,
      }),
      emailCaps: RedisAutomationEmailCapRepository.create({ connection: members.redis }),
      microbatchQueue: RedisAutomationMicrobatchQueueRepository.create({
        connection: members.redis,
      }),
      processStore: PrismaProcessStore.create({ database }),
    };
  }
}
