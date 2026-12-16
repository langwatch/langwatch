/**
 * Real Postgres (ADR-210): a model provider stores the person and API key it descends from when it
 * is created, and an update leaves both alone.
 * Spec: modules/model-provider/specs/model-provider-lineage.feature
 * @vitest-environment node
 */
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaModelProviderRepository } from "../repositories/prisma/prisma.model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderCommandService } from "../services/model-provider-command.service.ts";
import { ModelProviderKeysService } from "../services/model-provider-keys.service.ts";
import { ModelProviderScopeService } from "../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../services/model-provider-write-authorization.service.ts";
import {
  DB_URL,
  IdentityModelProviderCredentialCodec,
  createPrismaProjects,
  TestModelProviderCatalog,
  createTenancyFixture,
  cleanupTenancyFixture,
  createTestPrismaClient,
  createTestAuthzApi,
  idService,
  lineageCollaborators,
  noopConnectionRateLimiter,
  noopOnboardingDefaults,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

const alwaysPermitAuthz = createTestAuthzApi(async () => ({
  permitted: true,
  organizationRole: null,
}));

describe.skipIf(!DB_URL)("a model provider's lineage (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const ns = testNamespace("mp-lineage");
  const serviceKey = { id: `key-${ns}`, userId: null, lineageUserId: `alice-${ns}` } as ApiKey;
  const command = ModelProviderCommandService.create({
    privateEndpoints: { bindingsForOrganization: async () => [] },
    repository: PrismaModelProviderRepository.create(
      prisma,
      new IdentityModelProviderCredentialCodec(),
    ),
    scopes: ModelProviderScopeService.create({
      projects: createPrismaProjects(prisma),
      organizations: {
        getBillingProfile: async (input: { organizationId: string }) => ({
          id: input.organizationId,
        }),
      } as never,
    }),
    writeAuthorization: ModelProviderWriteAuthorizationService.create(
      ModelProviderAuthorizationService.create(alwaysPermitAuthz),
    ),
    credentialPolicy: ModelProviderKeysService.create(),
    catalog: new TestModelProviderCatalog(),
    connectionRateLimiter: noopConnectionRateLimiter,
    onboardingDefaults: noopOnboardingDefaults,
    ids: idService,
    defaults: {} as never,
    standing: lineageCollaborators.standing,
    apiKeys: createApiFixture<ApiKeyApi>({
      findById: async ({ id }) => (id === serviceKey.id ? serviceKey : null),
    }),
  } as never);
  let fixture: TenancyFixture;

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  /** @scenario A model provider made through an API key records that key and its person */
  it("stores the key's person and the key, and an update leaves them alone", async () => {
    const created = await command.upsert({
      projectId: fixture.projectId,
      provider: "openai",
      enabled: true,
      customKeys: { OPENAI_API_KEY: `sk-${ns}` },
      scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
      requestedBy: { apiKeyId: serviceKey.id, userId: null },
    });
    await command.upsert({
      id: created.id,
      projectId: fixture.projectId,
      provider: "openai",
      enabled: false,
      actorId: fixture.adminUserId,
    });

    const row = await prisma.modelProvider.findUniqueOrThrow({
      where: { id: created.id },
      select: { lineageUserId: true, lineageApiKeyId: true, enabled: true },
    });
    expect(row).toEqual({
      lineageUserId: serviceKey.lineageUserId,
      lineageApiKeyId: serviceKey.id,
      enabled: false,
    });
  });
});
