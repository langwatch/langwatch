import { MASKED_KEY_PLACEHOLDER } from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * The Azure drawer's save sequence, replayed with the payloads the drawer sends.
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

const ENDPOINT_A = "https://acme-a.openai.azure.com";
const ENDPOINT_B = "https://acme-b.openai.azure.com";

/** The credential fields the Azure drawer holds in its form state, keyed as it sends them. */
function drawerKeys({ apiKey, endpoint }: { apiKey: string; endpoint: string }) {
  return {
    AZURE_OPENAI_API_KEY: apiKey,
    AZURE_OPENAI_ENDPOINT: endpoint,
    AZURE_OPENAI_API_VERSION: "",
    AZURE_OPENAI_DECISIONS_DEPLOYMENT: "",
    AZURE_DECISION_1_DEPLOYMENT: "",
  };
}

describe.skipIf(!DB_URL)("Azure provider drawer save sequence (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const repository = PrismaModelProviderRepository.create(
    prisma,
    new IdentityModelProviderCredentialCodec(),
  );
  const command = ModelProviderCommandService.create({
    privateEndpoints: { bindingsForOrganization: async () => [] },
    repository,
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
    ...lineageCollaborators,
  } as never);

  const ns = testNamespace("mp-azure-seq");
  const STORED_KEY = `sk-azure-${ns}`;
  const HEADER_SECRET = `header-${ns}`;
  let fixture: TenancyFixture;
  let providerId: string;

  const save = (input: Record<string, unknown>) =>
    command.upsert({
      projectId: fixture.projectId,
      actorId: fixture.adminUserId,
      provider: "azure",
      enabled: true,
      scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
      ...input,
    } as never);

  const stored = () =>
    repository.getById({ id: providerId, organizationId: fixture.organizationId });

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
    const created = await save({
      customKeys: { AZURE_OPENAI_API_KEY: STORED_KEY, AZURE_OPENAI_ENDPOINT: ENDPOINT_A },
      extraHeaders: [],
    });
    providerId = created.id;
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  describe("given an Azure provider saved with a key and endpoint A", () => {
    /** @scenario The stored Azure key survives every save that leaves it untouched */
    it("keeps the key through a header add, a rename and a reopen-and-save", async () => {
      await save({
        id: providerId,
        extraHeaders: [{ key: "x-acme", value: HEADER_SECRET }],
      });
      expect((await stored()).customKeys?.AZURE_OPENAI_API_KEY).toBe(STORED_KEY);

      await save({
        id: providerId,
        name: "Azure EU",
        extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
      });
      expect((await stored()).customKeys?.AZURE_OPENAI_API_KEY).toBe(STORED_KEY);

      await save({
        id: providerId,
        name: "Azure EU",
        customKeys: drawerKeys({ apiKey: MASKED_KEY_PLACEHOLDER, endpoint: ENDPOINT_A }),
        extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
      });
      const afterReopen = await stored();
      expect(afterReopen.customKeys?.AZURE_OPENAI_API_KEY).toBe(STORED_KEY);
      expect(afterReopen.customKeys?.AZURE_OPENAI_ENDPOINT).toBe(ENDPOINT_A);
      expect(afterReopen.extraHeaders).toEqual([{ key: "x-acme", value: HEADER_SECRET }]);
    });

    describe("when only the endpoint changes and the key is left masked", () => {
      /** @scenario Moving an Azure provider to a new endpoint asks for the key again instead of dropping it */
      it("refuses the save and keeps the stored key, endpoint and header", async () => {
        await save({ id: providerId, extraHeaders: [{ key: "x-acme", value: HEADER_SECRET }] });

        await expect(
          save({
            id: providerId,
            customKeys: drawerKeys({ apiKey: MASKED_KEY_PLACEHOLDER, endpoint: ENDPOINT_B }),
            extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
          }),
        ).rejects.toMatchObject({ code: "model_provider_key_required_for_new_endpoint" });

        const after = await stored();
        expect(after.customKeys?.AZURE_OPENAI_API_KEY).toBe(STORED_KEY);
        expect(after.customKeys?.AZURE_OPENAI_ENDPOINT).toBe(ENDPOINT_A);
        expect(after.extraHeaders).toEqual([{ key: "x-acme", value: HEADER_SECRET }]);
      });
    });

    describe("when the endpoint changes with the key typed again and the headers left out", () => {
      /** @scenario Moving an Azure provider to a new endpoint asks for the key again instead of dropping it */
      it("refuses the save rather than dropping the stored header", async () => {
        await save({ id: providerId, extraHeaders: [{ key: "x-acme", value: HEADER_SECRET }] });

        await expect(
          save({
            id: providerId,
            customKeys: drawerKeys({ apiKey: `${STORED_KEY}-b`, endpoint: ENDPOINT_B }),
          }),
        ).rejects.toMatchObject({ code: "model_provider_key_required_for_new_endpoint" });

        expect((await stored()).extraHeaders).toEqual([{ key: "x-acme", value: HEADER_SECRET }]);
      });
    });

    describe("when the endpoint changes and the key and header are typed again", () => {
      /** @scenario Moving an Azure provider to a new endpoint asks for the key again instead of dropping it */
      it("saves the new key and header with the new endpoint", async () => {
        await save({
          id: providerId,
          customKeys: drawerKeys({ apiKey: `${STORED_KEY}-b`, endpoint: ENDPOINT_B }),
          extraHeaders: [{ key: "x-acme", value: `${HEADER_SECRET}-b` }],
        });

        const after = await stored();
        expect(after.customKeys?.AZURE_OPENAI_API_KEY).toBe(`${STORED_KEY}-b`);
        expect(after.customKeys?.AZURE_OPENAI_ENDPOINT).toBe(ENDPOINT_B);
        expect(after.extraHeaders).toEqual([{ key: "x-acme", value: `${HEADER_SECRET}-b` }]);
      });
    });
  });
});
