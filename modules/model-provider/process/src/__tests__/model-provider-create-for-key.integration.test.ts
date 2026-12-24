/**
 * Real Postgres behind the real route: a key adds a provider row next to the ones its
 * organization already holds, and never writes over one of them.
 * Spec: specs/features/platform-evaluator-and-model-provider-tools.feature
 * @vitest-environment node
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  createTestPrismaClient,
  DB_URL,
  IdentityModelProviderCredentialCodec,
  idService,
  lineageCollaborators,
  noopConnectionRateLimiter,
  noopOnboardingDefaults,
  type TenancyFixture,
  TestModelProviderCatalog,
  testNamespace,
} from "./support/model-provider-integration.support.ts";

describe.skipIf(!DB_URL)("POST /api/model-providers/organization/:provider (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const ns = testNamespace("mp-create-key");
  const caller = { apiKeyId: `key-${ns}`, userId: null };
  let fixture: TenancyFixture;

  /** The key may write its organization and its project, and no team. */
  const authz = createApiFixture<AuthzApi>({
    hasApiKeyPermission: async ({ apiKeyId, scope }) =>
      apiKeyId === caller.apiKeyId && scope.type === "org" && scope.id === fixture.organizationId,
    getApiKeyProjectDecision: (async ({ projectId }: { projectId: string }) => ({
      outcome: projectId === fixture.projectId ? "allowed" : "denied",
    })) as never,
    passesOwnerOnlyRule: async () => true,
  });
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
      ModelProviderAuthorizationService.create(authz),
    ),
    credentialPolicy: ModelProviderKeysService.create(),
    catalog: new TestModelProviderCatalog(),
    connectionRateLimiter: noopConnectionRateLimiter,
    onboardingDefaults: noopOnboardingDefaults,
    ids: idService,
    defaults: {} as never,
    ...lineageCollaborators,
  } as never);

  const post = (provider: string, body: unknown) => {
    const { app } = mountableModelProviderApp({
      modelProviders: { createUnattributed: (input) => command.createForKey(input) },
    });
    return createRestRuntime({
      audit: { record: async () => {} },
      authorization: restTestAuthorization(),
      identity: {
        authenticate: () => {
          throw new Error("the organization routes never ask the project door");
        },
      },
      doors: {
        api_key: {
          authenticate: () => ({
            actor: { type: "user" as const, id: "user-1" },
            scope: { tier: "organization" as const, id: fixture.organizationId },
          }),
        },
      },
    })
      .mount(modelProviderRest.router(), {
        app: () => app,
        onError: canonicalErrorResponse,
        middlewareContext: [
          bindMiddlewareContext(modelProviderKeyCaller, () => caller),
          bindMiddlewareContext(modelDefaultsRestCredential, () => null),
        ],
      })
      .fetch(
        new Request(`http://api.test/api/model-providers/organization/${provider}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
  };

  const rowsOf = (provider: string) =>
    prisma.modelProvider.findMany({
      where: { organizationId: fixture.organizationId, provider },
      include: { scopes: true },
      orderBy: { createdAt: "asc" },
    });

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  /** @scenario An API key adds a second row of a provider the organization already holds */
  it("adds a second Azure row and leaves the first exactly as it was", async () => {
    await command.upsert({
      organizationId: fixture.organizationId,
      provider: "azure",
      enabled: true,
      customKeys: {
        AZURE_OPENAI_API_KEY: "first-secret",
        AZURE_OPENAI_ENDPOINT: "https://first.openai.azure.com",
      },
      scopes: [{ scopeType: "ORGANIZATION", scopeId: fixture.organizationId }],
      requestedBy: caller,
    });
    const [first] = await rowsOf("azure");

    const response = await post("azure", {
      name: "Azure OpenAI EU",
      enabled: true,
      customKeys: {
        AZURE_OPENAI_API_KEY: "second-secret",
        AZURE_OPENAI_ENDPOINT: "https://eu.openai.azure.com",
      },
    });

    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain("second-secret");
    const created = JSON.parse(text) as { id: string; name: string };
    expect(created.name).toBe("Azure OpenAI EU");

    const rows = await rowsOf("azure");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === first?.id)).toEqual(first);
    const second = rows.find((row) => row.id === created.id);
    expect(second).toMatchObject({
      name: "Azure OpenAI EU",
      lineageApiKeyId: caller.apiKeyId,
      scopes: [{ scopeType: "ORGANIZATION", scopeId: fixture.organizationId }],
    });
    expect(JSON.stringify(second?.customKeys)).toContain("second-secret");
  });

  /** @scenario An API key adds a row for one team or project of its organization */
  it("adds a row for the project named in scopes only", async () => {
    const scopes = [{ scopeType: "PROJECT", scopeId: fixture.projectId }];

    const response = await post("openai", {
      enabled: true,
      customKeys: { OPENAI_API_KEY: "sk-test" },
      scopes: [...scopes, ...scopes],
    });

    expect(response.status).toBe(201);
    const rows = await rowsOf("openai");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scopes });
  });

  /** @scenario A create that names an existing row or a default model is refused */
  it.each([{ id: "mp_existing" }, { defaultModel: "gpt-6-luna" }])(
    "refuses %j and stores nothing",
    async (extra) => {
      const response = await post("mistral", {
        enabled: true,
        customKeys: { MISTRAL_API_KEY: "sk-test" },
        ...extra,
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: "validation_error" });
      await expect(rowsOf("mistral")).resolves.toEqual([]);
    },
  );

  /** @scenario An API key cannot add a row at a scope it may not write */
  it("refuses a scope the key may not write and stores nothing", async () => {
    const response = await post("anthropic", {
      enabled: true,
      customKeys: { ANTHROPIC_API_KEY: "sk-test" },
      scopes: [
        { scopeType: "ORGANIZATION", scopeId: fixture.organizationId },
        { scopeType: "TEAM", scopeId: fixture.teamId },
      ],
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "model_provider_scope_forbidden",
    });
    await expect(rowsOf("anthropic")).resolves.toEqual([]);
  });
});
