import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { GatewayServerConfig } from "@langwatch/gateway-contract";
import type { RateLimiter } from "@langwatch/process-stores";
import type { RedisConnection } from "@langwatch/redis-client";

import { GatewayBudgetClickHouseRepository } from "../clickhouse/clickhouse.gateway-budget.repository.ts";
import { ClickHouseGatewayLangWatchModelsSpendRepository } from "../clickhouse/clickhouse.gateway-langwatch-models-spend.repository.ts";
import {
  ClickHouseGatewayOpenAdmissionsSweepRepository,
  type GatewayClickHouseInstance,
} from "../clickhouse/clickhouse.gateway-open-admissions-sweep.repository.ts";
import { ClickHouseGatewayPiiRedactionLedgerRepository } from "../clickhouse/clickhouse.gateway-pii-redaction-ledger.repository.ts";
import { ClickHouseGatewayPrincipalSpendRepository } from "../clickhouse/clickhouse.gateway-principal-spend.repository.ts";
import {
  ClickHouseGatewaySession,
  type GatewayClickHouseResolver,
} from "../clickhouse/clickhouse.gateway-session.store.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../clickhouse/clickhouse.gateway-spend-events.repository.ts";
import type { GatewayCipher, GatewayRepositories } from "../gateway.repositories.ts";
import { PostgresGatewayRepositories } from "../prisma/prisma.gateway.repositories.ts";
import { RedisGatewayAgentCacheEntryRepository } from "../redis/redis.gateway-agent-cache.repository.ts";
import { RedisGatewayBudgetChangeDedupeRepository } from "../redis/redis.gateway-budget-change-dedupe.repository.ts";
import { RedisGatewayInternalNonceRepository } from "../redis/redis.gateway-internal-nonce.repository.ts";
import { RedisGatewayModelsOrgLimitRepository } from "../redis/redis.gateway-models-org-limit.repository.ts";
import { RedisGatewaySpendFoldCacheRepository } from "../redis/redis.gateway-spend-fold-cache.repository.ts";

/**
 * The shared server, then one routed organization per distinct private server,
 * as main's `getAllClickHouseInstances` listed them: two organizations on one
 * private server are swept once. Read per sweep, never at boot.
 */
function everyClickHouseServer(clickhouse: ClickHouseQueryClient): GatewayClickHouseInstance[] {
  // Copied: the client changes its routes in place while an organization moves.
  const routes = new Map(clickhouse.privateRoutes());
  const organizationByServer = new Map<string, string>();
  for (const [organizationId, url] of routes) {
    if (!organizationByServer.has(url)) organizationByServer.set(url, organizationId);
  }
  // A row naming no organization cannot be routed, so it counts on the server that holds it.
  const servedBy =
    (url: string | undefined): GatewayClickHouseInstance["serves"] =>
    ({ organizationId }) =>
      organizationId === "" || routes.get(organizationId) === url;
  return [
    {
      target: "shared",
      client: ClickHouseGatewaySession.create({ clickhouse, tenantId: "" }),
      serves: servedBy(undefined),
    },
    ...[...organizationByServer].map(([url, organizationId]) => ({
      target: organizationId,
      client: ClickHouseGatewaySession.create({ clickhouse, tenantId: "", organizationId }),
      serves: servedBy(url),
    })),
  ];
}

/**
 * The gateway's live stores: rows in Postgres, spend in ClickHouse, warm state in Redis. The
 * process's cipher seals tokens and agent-cache values at rest.
 */
export class LiveGatewayRepositories {
  static readonly requires = [
    "prisma",
    "clickhouse",
    "encryption",
    "redis",
    "rateLimiter",
  ] as const;

  static create({
    prisma,
    clickhouse,
    encryption,
    redis,
    rateLimiter,
    config,
  }: Readonly<{
    prisma: Parameters<typeof PostgresGatewayRepositories.create>[0]["prisma"];
    /** The process's ONE routing client, resolved per tenant rather than a second pool. */
    clickhouse: ClickHouseQueryClient;
    encryption: GatewayCipher;
    redis: RedisConnection;
    rateLimiter: RateLimiter;
    config: Pick<GatewayServerConfig, "foldCacheTtlSeconds">;
  }>): GatewayRepositories {
    // `Promise.resolve`: there is nothing to open, the routing client already exists.
    const resolveClickHouse: GatewayClickHouseResolver = (tenantId) =>
      Promise.resolve(ClickHouseGatewaySession.create({ clickhouse, tenantId }));
    const budgetSpend = GatewayBudgetClickHouseRepository.create(resolveClickHouse);

    return {
      ...PostgresGatewayRepositories.create({ prisma, budgetSpend, encryption }),
      budgetSpend,
      principalSpend: ClickHouseGatewayPrincipalSpendRepository.create(resolveClickHouse),
      spendEvents: ClickHouseGatewaySpendEventsRepository.create(resolveClickHouse, clickhouse),
      openAdmissions: ClickHouseGatewayOpenAdmissionsSweepRepository.create(() =>
        Promise.resolve(everyClickHouseServer(clickhouse)),
      ),
      piiRedactionLedger: ClickHouseGatewayPiiRedactionLedgerRepository.create(() =>
        Promise.resolve(everyClickHouseServer(clickhouse)),
      ),
      langwatchModelsSpend:
        ClickHouseGatewayLangWatchModelsSpendRepository.create(resolveClickHouse),
      agentCache: RedisGatewayAgentCacheEntryRepository.create({ redis, cipher: encryption }),
      spendFoldCache: RedisGatewaySpendFoldCacheRepository.create({
        redis,
        ttlSeconds: config.foldCacheTtlSeconds,
      }),
      budgetChangeDedupe: RedisGatewayBudgetChangeDedupeRepository.create(redis),
      internalNonces: RedisGatewayInternalNonceRepository.create(redis),
      modelsOrgLimit: RedisGatewayModelsOrgLimitRepository.create({ limiter: rateLimiter }),
    };
  }
}
