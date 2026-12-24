import { MASKED_KEY_PLACEHOLDER } from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * Real-Postgres coverage for the credential a customer never retyped.
 * @vitest-environment node
 * @see specs/model-providers/provider-configuration.feature
 */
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

describe.skipIf(!DB_URL)(
  "ModelProviderCommandService credential preservation (real Postgres)",
  () => {
    const prisma: PrismaClient = createTestPrismaClient();
    const repository = PrismaModelProviderRepository.create(
      prisma,
      new IdentityModelProviderCredentialCodec(),
    );
    const scopes = ModelProviderScopeService.create({
      projects: createPrismaProjects(prisma),
      organizations: {
        getBillingProfile: async (input: { organizationId: string }) => ({
          id: input.organizationId,
        }),
      } as never,
    });
    const writeAuthorization = ModelProviderWriteAuthorizationService.create(
      ModelProviderAuthorizationService.create(alwaysPermitAuthz),
    );
    const command = ModelProviderCommandService.create({
      privateEndpoints: { bindingsForOrganization: async () => [] },
      repository,
      scopes,
      writeAuthorization,
      credentialPolicy: ModelProviderKeysService.create(),
      catalog: new TestModelProviderCatalog(),
      connectionRateLimiter: noopConnectionRateLimiter,
      onboardingDefaults: noopOnboardingDefaults,
      ids: idService,
      defaults: {} as never,
      ...lineageCollaborators,
    } as never);

    const ns = testNamespace("mp-cred");
    const STORED_KEY = `sk-actual-${ns}`;
    let fixture: TenancyFixture;

    beforeAll(async () => {
      fixture = await createTenancyFixture(prisma, ns);
    });

    afterAll(async () => {
      await cleanupTenancyFixture(prisma, fixture);
      await prisma.$disconnect();
    });

    describe("given an azure provider saved with a key, an endpoint and a header", () => {
      describe("when the save answers with the stored provider", () => {
        /** @scenario Saving a provider answers with its credentials masked */
        it("masks the key and the header value and keeps the endpoint", async () => {
          const plaintextKey = `sk-answer-${ns}`;
          const headerSecret = `header-${ns}`;
          const saved = await command.upsert({
            projectId: fixture.projectId,
            actorId: fixture.adminUserId,
            provider: "azure",
            enabled: true,
            customKeys: {
              AZURE_OPENAI_API_KEY: plaintextKey,
              AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
            },
            extraHeaders: [{ key: "x-acme", value: headerSecret }],
            scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
          } as never);

          expect(saved.customKeys).toEqual({
            AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
            AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
          });
          expect(saved.extraHeaders).toEqual([{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }]);
          expect(JSON.stringify(saved)).not.toContain(plaintextKey);
          expect(JSON.stringify(saved)).not.toContain(headerSecret);
        });
      });
    });

    describe("given an azure provider with stored credentials", () => {
      describe("when the payload carries only an extra header", () => {
        /** @scenario A payload that leaves the endpoint out is refused instead of dropping the key */
        it("is refused and the stored credentials survive", async () => {
          const created = await command.upsert({
            projectId: fixture.projectId,
            actorId: fixture.adminUserId,
            provider: "azure",
            enabled: true,
            customKeys: {
              AZURE_OPENAI_API_KEY: STORED_KEY,
              AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
            },
            scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
          } as never);

          await expect(
            command.upsert({
              projectId: fixture.projectId,
              actorId: fixture.adminUserId,
              id: created.id,
              provider: "azure",
              enabled: true,
              customKeys: { "api-key": "header-secret" },
              scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
            } as never),
          ).rejects.toMatchObject({ code: "model_provider_key_required_for_new_endpoint" });

          const stored = await repository.getById({
            id: created.id,
            organizationId: fixture.organizationId,
          });
          expect(stored.customKeys).toEqual({
            AZURE_OPENAI_API_KEY: STORED_KEY,
            AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
          });
        });
      });
    });
  },
);
