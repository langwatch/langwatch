/**
 * Real Postgres (ADR-210): the module as production composes it stores a provider's lineage once.
 * Authz and API key are doubles, so the suspension case is wiring (real in apps/api).
 * Spec: modules/model-provider/specs/model-provider-lineage.feature
 * @vitest-environment node
 */
import { HandledError } from "@langwatch/handled-error";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createModelProviderTestApiKey,
  createModelProviderTestApiKeys,
  createModelProviderTestApp,
  createModelProviderTestPermissions,
} from "../app/__tests__/model-provider.fixture.ts";
import { MemoryModelProviderRateLimitRepository } from "../repositories/memory/memory.model-provider-rate-limit.repository.ts";
import { MemoryModelProviderServedModelsRepository } from "../repositories/memory/memory.model-provider-served-models.repository.ts";
import { PrismaModelCostRepository } from "../repositories/prisma/prisma.model-cost.repository.ts";
import { PrismaModelDefaultRepository } from "../repositories/prisma/prisma.model-default.repository.ts";
import { PrismaModelProviderRepository } from "../repositories/prisma/prisma.model-provider.repository.ts";
import {
  DB_URL,
  IdentityModelProviderCredentialCodec,
  createPrismaProjects,
  createTenancyFixture,
  cleanupTenancyFixture,
  createTestPrismaClient,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

describe.skipIf(!DB_URL)("a model provider's lineage (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const ns = testNamespace("mp-lineage");
  let fixture: TenancyFixture;
  let suspended: TenancyFixture;

  function moduleFor({ suspendedOrganizationIds }: { suspendedOrganizationIds: string[] }) {
    const serviceKey = createModelProviderTestApiKey({
      id: `key-${ns}`,
      organizationId: fixture.organizationId,
      lineageUserId: `alice-${ns}`,
    });
    const app = createModelProviderTestApp({
      repositories: {
        providers: PrismaModelProviderRepository.create(
          prisma,
          new IdentityModelProviderCredentialCodec(),
        ),
        defaults: PrismaModelDefaultRepository.create(prisma),
        costs: PrismaModelCostRepository.create(prisma),
        rateLimits: MemoryModelProviderRateLimitRepository.create(),
        servedModels: MemoryModelProviderServedModelsRepository.create(),
      },
      dependencies: {
        projects: createPrismaProjects(prisma),
        permissions: createModelProviderTestPermissions({
          writerIds: [fixture.adminUserId, suspended.adminUserId],
          suspendedOrganizationIds,
        }),
        apiKeys: createModelProviderTestApiKeys([serviceKey]),
      },
    });
    return { app, serviceKey };
  }

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
    suspended = await createTenancyFixture(prisma, `${ns}-suspended`);
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await cleanupTenancyFixture(prisma, suspended);
    await prisma.$disconnect();
  });

  /** @scenario A model provider made through an API key records that key and its person */
  it("stores the key's person and the key, and an update leaves them alone", async () => {
    const { app, serviceKey } = moduleFor({ suspendedOrganizationIds: [suspended.organizationId] });

    const created = await app.upsertUnattributed({
      projectId: fixture.projectId,
      provider: "openai",
      enabled: true,
      customKeys: { OPENAI_API_KEY: `sk-${ns}` },
      requestedBy: { apiKeyId: serviceKey.id, userId: null },
    });
    await app.upsert(
      { id: created.id, projectId: fixture.projectId, provider: "openai", enabled: false },
      { id: fixture.adminUserId },
    );

    const row = await prisma.modelProvider.findUniqueOrThrow({
      where: { id: created.id },
      select: { organizationId: true, lineageUserId: true, lineageApiKeyId: true, enabled: true },
    });
    expect(row).toEqual({
      organizationId: fixture.organizationId,
      lineageUserId: serviceKey.lineageUserId,
      lineageApiKeyId: serviceKey.id,
      enabled: false,
    });
  });

  it("stores no row once authz answers the organisation suspended", async () => {
    const { app } = moduleFor({ suspendedOrganizationIds: [suspended.organizationId] });

    const refusal = await app
      .upsert(
        {
          projectId: suspended.projectId,
          provider: "openai",
          enabled: true,
          customKeys: { OPENAI_API_KEY: `sk-${ns}` },
        },
        { id: suspended.adminUserId },
      )
      .then(
        () => null,
        (error: unknown) => (HandledError.isHandled(error) ? error.code : error),
      );

    expect(refusal).toBe("organization_suspended");
    expect(
      await prisma.modelProvider.count({ where: { organizationId: suspended.organizationId } }),
    ).toBe(0);
  });
});
