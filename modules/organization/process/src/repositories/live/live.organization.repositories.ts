import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { EventReadSeat } from "@langwatch/eventing";
import type { RedisConnection } from "@langwatch/redis-client";

import { ClickHousePlacementRepository } from "../clickhouse/clickhouse.placement.repository.ts";
import { ClickHousePrivateClickHouseRoutesRepository } from "../clickhouse/clickhouse.private-clickhouse-routes.repository.ts";
import { EventingOrganizationDeparturesRepository } from "../eventing/eventing.organization-departures.repository.ts";
import { ObjectStoragePrivateS3AccountsRepository } from "../object-storage/object-storage.private-s3-accounts.repository.ts";
import type { OrganizationRepositories } from "../organization.repositories.ts";
import { PostgresOrganizationRepositories } from "../prisma/prisma.organization.repositories.ts";
import { RedisOrganizationInviteRateLimitRepository } from "../redis/redis.organization-invite-rate-limit.repository.ts";
import { RedisPendingSeatRoleChangeRepository } from "../redis/redis.pending-seat-role-change.repository.ts";
import { RedisPlusAddressDecisionClaimRepository } from "../redis/redis.plus-address-decision-claim.repository.ts";
import { RedisSeatApprovalPaymentRepository } from "../redis/redis.seat-approval-payment.repository.ts";

/**
 * Organization's live stores: Postgres rows sealed by the cipher; the invite counter in Redis; the
 * placements and private route variables ClickHouse and object storage were configured with; its
 * own event log.
 */
export class LiveOrganizationRepositories {
  static readonly requires = [
    "prisma",
    "encryption",
    "redis",
    "clickhouse",
    "objectStorage",
    "eventReadSeat",
  ] as const;

  static create({
    prisma,
    encryption,
    redis,
    clickhouse,
    objectStorage,
    eventReadSeat,
  }: Readonly<{
    prisma: Parameters<typeof PostgresOrganizationRepositories.create>[0]["prisma"];
    encryption: Parameters<typeof PostgresOrganizationRepositories.create>[0]["encryption"];
    redis: RedisConnection;
    clickhouse: ClickHouseQueryClient;
    objectStorage: Parameters<
      typeof ObjectStoragePrivateS3AccountsRepository.create
    >[0]["objectStorage"];
    eventReadSeat: EventReadSeat;
  }>): OrganizationRepositories {
    return {
      ...PostgresOrganizationRepositories.create({ prisma, encryption }),
      inviteRateLimit: RedisOrganizationInviteRateLimitRepository.create(redis),
      pendingSeatRoleChanges: RedisPendingSeatRoleChangeRepository.create(redis),
      seatApprovalPayments: RedisSeatApprovalPaymentRepository.create(redis),
      plusAddressDecisionClaims: RedisPlusAddressDecisionClaimRepository.create(redis),
      privateClickHouseRoutes: ClickHousePrivateClickHouseRoutesRepository.create({ clickhouse }),
      privateS3Accounts: ObjectStoragePrivateS3AccountsRepository.create({ objectStorage }),
      placements: ClickHousePlacementRepository.create({ clickhouse }),
      departures: EventingOrganizationDeparturesRepository.create({ eventReadSeat }),
    };
  }
}
