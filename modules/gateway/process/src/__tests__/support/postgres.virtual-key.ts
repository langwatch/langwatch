import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { VirtualKeyCryptoService } from "../../features/virtual-key/services/virtual-key-crypto.service.ts";
import { VirtualKeyService } from "../../features/virtual-key/services/virtual-key.service.ts";
import { PrismaGatewayAuditRepository } from "../../repositories/prisma/prisma.gateway-audit.repository.ts";
import { PrismaGatewayChangeEventsRepository } from "../../repositories/prisma/prisma.gateway-change-event.repository.ts";
import { PrismaGatewayKeyBudgetRepository } from "../../repositories/prisma/prisma.gateway-key-budget.repository.ts";
import { PrismaGatewayScopeResolutionRepository } from "../../repositories/prisma/prisma.gateway-scope-resolution.repository.ts";
import { PrismaGatewayTransactionRepository } from "../../repositories/prisma/prisma.gateway.repositories.ts";
import { PrismaGatewayVirtualKeyRepository } from "../../repositories/prisma/prisma.virtual-key.repository.ts";
import {
  GatewayScopeResolutionService,
  type GatewayPlatformProviders,
} from "../../services/gateway-scope-resolution.service.ts";

/** A deployment holding no provider keys of its own, which is what a self-hosted install is. */
const NO_PLATFORM_PROVIDERS: GatewayPlatformProviders = {
  platformProviderChain: () => Promise.resolve([]),
};

/**
 * The write-path service wired to this deployment's Postgres, with a fixed
 * test pepper. Characterization suites assert against real rows, so they
 * compose the concrete repositories the way a process does.
 */
function createVirtualKeyServiceForTest(
  prisma: PrismaClient,
  projects: ProjectApi,
  lineage: Readonly<{
    standing?: Pick<AuthzApi, "getStanding">;
    apiKeys?: Pick<ApiKeyApi, "findById">;
  }> = {},
): VirtualKeyService {
  return VirtualKeyService.create({
    transactions: PrismaGatewayTransactionRepository.create({ database: prisma }),
    keyBudgets: PrismaGatewayKeyBudgetRepository.create({ database: prisma }),
    scopeResolution: GatewayScopeResolutionService.create({
      repository: PrismaGatewayScopeResolutionRepository.create({ database: prisma }),
      platformProviders: NO_PLATFORM_PROVIDERS,
      projects,
    }),
    projects,
    repository: PrismaGatewayVirtualKeyRepository.create(prisma),
    changeEvents: PrismaGatewayChangeEventsRepository.create(prisma),
    auditLog: PrismaGatewayAuditRepository.create(prisma),
    crypto: VirtualKeyCryptoService.create({ pepper: "test-virtual-key-pepper" }),
    standing:
      lineage.standing ??
      createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
    apiKeys: lineage.apiKeys ?? createApiFixture<ApiKeyApi>({ findById: async () => null }),
  });
}

export class PostgresVirtualKeyAdapter {
  private constructor() {}

  static create(): PostgresVirtualKeyAdapter {
    return new PostgresVirtualKeyAdapter();
  }

  static createVirtualKeyServiceForTest = createVirtualKeyServiceForTest;
}
