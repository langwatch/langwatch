/**
 * A save that leaves the credential fields as they were, in every way the drawer and the API send
 * it, against real Postgres.
 * @vitest-environment node
 * @see specs/model-providers/provider-configuration.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { MASKED_KEY_PLACEHOLDER } from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaModelProviderRepository } from "../repositories/prisma/prisma.model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderCommandService } from "../services/model-provider-command.service.ts";
import { ModelProviderKeysService } from "../services/model-provider-keys.service.ts";
import { ModelProviderScopeService } from "../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../services/model-provider-write-authorization.service.ts";
import { mountableModelProviderApp } from "../transport/__tests__/model-provider.harness.ts";
import { modelDefaultsRestCredential } from "../transport/model-defaults.rest.ts";
import { modelProviderKeyCaller, modelProviderRest } from "../transport/model-provider.rest.ts";
import {
  cleanupTenancyFixture,
  createPrismaProjects,
  createTenancyFixture,
  createTestAuthzApi,
  createTestPrismaClient,
  DB_URL,
  IdentityModelProviderCredentialCodec,
  idService,
  lineageCollaborators,
  noopConnectionRateLimiter,
  noopOnboardingDefaults,
  TestModelProviderCatalog,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

const STORED = [
  {
    provider: "vertex_ai",
    secret: "GOOGLE_APPLICATION_CREDENTIALS",
    shown: { VERTEXAI_PROJECT: "acme-ai", VERTEXAI_LOCATION: "europe-west4" },
    key: JSON.stringify({ type: "service_account", project_id: "acme-ai" }),
    changed: [{ VERTEXAI_LOCATION: "us-central1" }, { VERTEXAI_PROJECT: "acme-research" }],
    model: "gemini-2.5-flash",
  },
];

describe.skipIf(!DB_URL)("a save that leaves the credential fields as they were", () => {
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
      ModelProviderAuthorizationService.create(
        createTestAuthzApi(async () => ({ permitted: true, organizationRole: null })),
      ),
    ),
    credentialPolicy: ModelProviderKeysService.create(),
    catalog: new TestModelProviderCatalog(),
    connectionRateLimiter: noopConnectionRateLimiter,
    onboardingDefaults: noopOnboardingDefaults,
    ids: idService,
    defaults: {} as never,
    ...lineageCollaborators,
  } as never);

  let fixture: TenancyFixture;

  const save = (provider: string, input: Record<string, unknown>) =>
    command.upsert({
      projectId: fixture.projectId,
      actorId: fixture.adminUserId,
      provider,
      enabled: true,
      scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
      ...input,
    } as never);

  const read = (id: string) => repository.getById({ id, organizationId: fixture.organizationId });

  /** The project's PUT route, saving through the real command service. */
  const put = (provider: string, body: Record<string, unknown>) => {
    const { app } = mountableModelProviderApp({
      modelProviders: {
        upsertUnattributed: ((input: never) => command.upsertByProviderKey(input)) as never,
        getForProject: (async () => ({})) as never,
      },
    });
    const scope = { tier: "project" as const, id: fixture.projectId };
    return createRestRuntime({
      audit: { record: async () => {} },
      authorization: restTestAuthorization(),
      identity: {
        authenticate: () => ({ actor: { type: "user", id: fixture.adminUserId }, scope }),
      },
      doors: {
        api_key: {
          authenticate: () => {
            throw new Error("the project routes never ask the key door");
          },
        },
      },
    })
      .mount(modelProviderRest.router(), {
        app: () => app,
        credential: "project",
        onError: canonicalErrorResponse,
        middlewareContext: [
          bindMiddlewareContext(modelDefaultsRestCredential, () => null),
          bindMiddlewareContext(modelProviderKeyCaller, () => ({ apiKeyId: null, userId: null })),
        ],
      })
      .fetch(
        new Request(`http://api.test/api/model-providers/${provider}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: true, ...body }),
        }),
      );
  };

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, testNamespace("mp-unchanged"));
  });

  beforeEach(async () => {
    const { organizationId } = fixture;
    const rows = await prisma.modelProvider.findMany({
      where: { organizationId },
      select: { id: true },
    });
    await prisma.modelProviderScope.deleteMany({
      where: { modelProviderId: { in: rows.map(({ id }) => id) } },
    });
    await prisma.modelProvider.deleteMany({ where: { organizationId } });
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  describe.each(STORED)(
    "given a stored $provider provider",
    ({ provider, secret, shown, key, changed, model }) => {
      const customKeys = { ...shown, [secret]: key };
      const customModels = [{ id: model, label: model, type: "chat" }];

      const drawerSaves: [string, Record<string, unknown>][] = [
        ["renames it", { name: "Renamed" }],
        ["changes only its models", { customModels }],
        ["sends the shown fields without the key", { customKeys: shown }],
        [
          "sends the mask for the key",
          { customKeys: { ...shown, [secret]: MASKED_KEY_PLACEHOLDER } },
        ],
        ["sends the key field empty", { customKeys: { ...shown, [secret]: "" } }],
        [
          "renames it and sends the mask",
          {
            name: "Renamed",
            customKeys: { ...shown, [secret]: MASKED_KEY_PLACEHOLDER },
          },
        ],
      ];

      /** @scenario A save that leaves the credential fields as they were keeps the key */
      it.each(drawerSaves)("keeps the key when the drawer %s", async (_name, input) => {
        const { id } = await save(provider, { name: "Stored", customKeys });

        await save(provider, { id, ...input });

        const row = await read(id);
        expect(row.customKeys).toEqual(customKeys);
        expect(row).toMatchObject({ name: "Stored", ...input, customKeys });
      });

      const restSaves: [string, Record<string, unknown>][] = [
        ["only its models", { customModels: [model] }],
        ["the shown fields without the key", { customKeys: shown }],
        [
          "the mask the API reads out",
          {
            customKeys: { ...shown, [secret]: MASKED_KEY_PLACEHOLDER },
          },
        ],
      ];

      /** @scenario A save that leaves the credential fields as they were keeps the key */
      it.each(restSaves)("keeps the key when a REST save sends %s", async (_name, body) => {
        const { id } = await save(provider, { name: "Stored", customKeys });

        const response = await put(provider, body);

        expect(response.status).toBe(200);
        expect((await read(id)).customKeys).toEqual(customKeys);
      });

      /** @scenario Changing a Vertex AI location or project asks for the key again */
      it.each(changed.map((change) => [change]))(
        "asks for the key again for %j",
        async (change) => {
          const { id } = await save(provider, { name: "Stored", customKeys });

          await expect(
            save(provider, { id, customKeys: { ...shown, ...change } }),
          ).rejects.toMatchObject({ code: "model_provider_key_required_for_new_endpoint" });
          expect((await read(id)).customKeys).toEqual(customKeys);

          await save(provider, { id, customKeys: { ...customKeys, ...change } });
          expect((await read(id)).customKeys).toEqual({ ...customKeys, ...change });
        },
      );
    },
  );

  describe("given a stored Vertex AI provider", () => {
    /** @scenario A typed Vertex AI key has to be a service account key */
    it("stores no mask as the key of a new provider", async () => {
      const { provider, secret, shown } = STORED[0]!;

      await expect(
        save(provider, { customKeys: { ...shown, [secret]: MASKED_KEY_PLACEHOLDER } }),
      ).rejects.toMatchObject({ name: "ZodError" });
      expect(
        await prisma.modelProvider.count({ where: { organizationId: fixture.organizationId } }),
      ).toBe(0);
    });

    /** @scenario A Vertex AI location or project has Google Cloud's format */
    it("stores nothing for a location with a space in it", async () => {
      const { provider, secret, shown, key } = STORED[0]!;
      const customKeys = { ...shown, [secret]: key };
      const { id } = await save(provider, { name: "Stored", customKeys });

      await expect(
        save(provider, { id, customKeys: { ...customKeys, VERTEXAI_LOCATION: "us central1" } }),
      ).rejects.toMatchObject({ name: "ZodError" });
      expect((await read(id)).customKeys).toEqual(customKeys);
    });
  });
});
