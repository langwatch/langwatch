// A provider switched on with no credential it can reach fails every call it serves, so the
// save itself is refused; a deployment's own settings and a managed provider still count.

import type { AuthzApi } from "@langwatch/authz-contract";
import type { ModelProvider, ModelProviderWriteRequest } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { UnavailableModelProviderCredentialProbeService } from "../../features/credential-probe/services/unavailable-model-provider-credential-probe.service.ts";
import { MemoryModelProviderRepositories } from "../../repositories/memory/memory.model-provider.repositories.ts";
import { ManagedModelProviderGatewayService } from "../../services/managed-model-provider-gateway.service.ts";
import { RegistryModelProviderCatalogService } from "../../services/registry-model-provider-catalog.service.ts";
import { UnmanagedModelProviderGatewayService } from "../../services/unmanaged-model-provider-gateway.service.ts";
import {
  createModelProviderTestApp,
  createModelProviderTestManagedProviders,
  createModelProviderTestProjects,
} from "./model-provider.fixture.ts";

const ORGANIZATION_SCOPE = [{ scopeType: "ORGANIZATION" as const, scopeId: "organization-1" }];
const CALLER = { id: "user-1" };

function keyedRow(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: "provider-1",
    organizationId: "organization-1",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: ORGANIZATION_SCOPE,
    customKeys: { OPENAI_API_KEY: "sk-invented" },
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
    ...overrides,
  };
}

function catalogFor({
  environment = {},
  managedOrganizationIds = [],
  managedProviders,
  isSaas = false,
}: {
  environment?: Record<string, string>;
  managedOrganizationIds?: string[];
  managedProviders?: string[];
  isSaas?: boolean;
}) {
  return RegistryModelProviderCatalogService.create({
    managed:
      managedOrganizationIds.length > 0
        ? ManagedModelProviderGatewayService.create({
            managed: createModelProviderTestManagedProviders({
              organizationIds: managedOrganizationIds,
              providers: managedProviders,
            }),
            projects: createModelProviderTestProjects(),
          })
        : UnmanagedModelProviderGatewayService.create(),
    probe: UnavailableModelProviderCredentialProbeService.create(),
    systemProviderEnvironment: environment,
    isSaas,
  });
}

async function appWith({
  row,
  environment,
  managedOrganizationIds,
  managedProviders,
  isSaas,
}: {
  row?: ModelProvider;
  environment?: Record<string, string>;
  managedOrganizationIds?: string[];
  managedProviders?: string[];
  isSaas?: boolean;
}) {
  const repositories = MemoryModelProviderRepositories.create();
  if (row) await repositories.providers.create(row, { userId: null, apiKeyId: null });
  const app = createModelProviderTestApp({
    repositories,
    infrastructure: {
      catalog: catalogFor({ environment, managedOrganizationIds, managedProviders, isSaas }),
    },
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        getDecision: async () => ({ permitted: true, organizationRole: null }),
        passesOwnerOnlyRule: async () => true,
        getStanding: async () => ({ person: true, organization: true }),
      }),
    },
  });

  return { app, repositories };
}

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  const error: unknown = await promise.then(
    () => void 0,
    (caught: unknown) => caught,
  );
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function write(overrides: Partial<ModelProviderWriteRequest>): ModelProviderWriteRequest {
  return {
    organizationId: "organization-1",
    provider: "openai",
    enabled: true,
    scopes: ORGANIZATION_SCOPE,
    ...overrides,
  };
}

describe("ModelProviderModule.upsert, switching on a provider", () => {
  describe("given a deployment that supplies no OpenAI setting", () => {
    describe("when the provider is created enabled with no keys", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("refuses with model_provider_credentials_required and stores nothing", async () => {
        const { app, repositories } = await appWith({});

        expect(await codeOf(app.upsert(write({}), CALLER))).toBe(
          "model_provider_credentials_required",
        );
        expect(await repositories.providers.findForOrganization("organization-1")).toEqual([]);
      });
    });

    describe("when a disabled keyless row is switched on", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("refuses with model_provider_credentials_required", async () => {
        const { app } = await appWith({ row: keyedRow({ enabled: false, customKeys: null }) });

        expect(await codeOf(app.upsert(write({ id: "provider-1" }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
      });
    });

    describe("when the provider is created enabled with its key", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it enabled", async () => {
        const { app } = await appWith({});

        const saved = await app.upsert(
          write({ customKeys: { OPENAI_API_KEY: "sk-invented" } }),
          CALLER,
        );

        expect(saved.enabled).toBe(true);
      });
    });

    describe("when the provider is created disabled with no keys", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it disabled", async () => {
        const { app } = await appWith({});

        const saved = await app.upsert(write({ enabled: false }), CALLER);

        expect(saved.enabled).toBe(false);
      });
    });

    describe("when a keyed row is edited without its key being sent again", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves the edit and keeps the stored key", async () => {
        const { app, repositories } = await appWith({ row: keyedRow({ enabled: false }) });

        await app.upsert(write({ id: "provider-1", name: "Renamed" }), CALLER);

        const stored = await repositories.providers.getById({ id: "provider-1" });
        expect(stored).toMatchObject({
          enabled: true,
          name: "Renamed",
          customKeys: { OPENAI_API_KEY: "sk-invented" },
        });
      });
    });
  });

  describe("given a self-hosted deployment that supplies the provider's setting itself", () => {
    describe("when the provider is created enabled with no keys", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it enabled, served by the deployment's value", async () => {
        const { app } = await appWith({
          environment: { OPENAI_BASE_URL: "https://inference.acme.internal/v1" },
        });

        const saved = await app.upsert(write({}), CALLER);

        expect(saved.enabled).toBe(true);
      });
    });

    describe("when the deployment holds the provider's key", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it enabled", async () => {
        const { app } = await appWith({ environment: { OPENAI_API_KEY: "sk-deployment" } });

        const saved = await app.upsert(write({}), CALLER);

        expect(saved.enabled).toBe(true);
      });
    });
  });

  describe("given the hosted deployment, whose environment holds LangWatch's own OpenAI key", () => {
    const hosted = { isSaas: true, environment: { OPENAI_API_KEY: "sk-langwatch-system" } };

    describe("when OpenAI is created enabled with no keys", () => {
      /** @scenario "On the hosted deployment only a stored key lets a provider be switched on" */
      it("refuses with model_provider_credentials_required and stores nothing", async () => {
        const { app, repositories } = await appWith(hosted);

        expect(await codeOf(app.upsert(write({}), CALLER))).toBe(
          "model_provider_credentials_required",
        );
        expect(await repositories.providers.findForOrganization("organization-1")).toEqual([]);
      });
    });

    describe("when a disabled keyless OpenAI row is switched on", () => {
      /** @scenario "On the hosted deployment only a stored key lets a provider be switched on" */
      it("refuses with model_provider_credentials_required", async () => {
        const { app } = await appWith({
          ...hosted,
          row: keyedRow({ enabled: false, customKeys: null }),
        });

        expect(await codeOf(app.upsert(write({ id: "provider-1" }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
      });
    });

    describe("when OpenAI is created enabled with its own key", () => {
      /** @scenario "On the hosted deployment only a stored key lets a provider be switched on" */
      it("saves it enabled", async () => {
        const { app } = await appWith(hosted);

        const saved = await app.upsert(
          write({ customKeys: { OPENAI_API_KEY: "sk-invented" } }),
          CALLER,
        );

        expect(saved.enabled).toBe(true);
      });
    });

    describe("when Bedrock is created enabled for an organization LangWatch manages", () => {
      /** @scenario "On the hosted deployment only a stored key lets a provider be switched on" */
      it("saves it enabled", async () => {
        const { app } = await appWith({ ...hosted, managedOrganizationIds: ["organization-1"] });

        const saved = await app.upsert(write({ provider: "bedrock" }), CALLER);

        expect(saved.enabled).toBe(true);
      });
    });
  });

  describe("given an organization whose Bedrock credentials LangWatch manages", () => {
    describe("when Bedrock is created enabled with no keys", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it enabled", async () => {
        const { app } = await appWith({ managedOrganizationIds: ["organization-1"] });

        const saved = await app.upsert(write({ provider: "bedrock" }), CALLER);

        expect(saved.enabled).toBe(true);
      });
    });

    describe("when Bedrock is created enabled with the managed marker the form sends", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("saves it enabled", async () => {
        const { app } = await appWith({ managedOrganizationIds: ["organization-1"] });

        const saved = await app.upsert(
          write({ provider: "bedrock", customKeys: { MANAGED: "true" } }),
          CALLER,
        );

        expect(saved.enabled).toBe(true);
      });
    });
  });

  describe("given an organization LangWatch does not manage, and a row keyed with the managed marker", () => {
    describe("when OpenAI is created enabled on a self-hosted deployment", () => {
      /** @scenario "A managed marker does not switch on a provider LangWatch does not manage" */
      it("refuses with model_provider_credentials_required and stores nothing", async () => {
        const { app, repositories } = await appWith({});

        expect(await codeOf(app.upsert(write({ customKeys: { MANAGED: "true" } }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
        expect(await repositories.providers.findForOrganization("organization-1")).toEqual([]);
      });
    });

    describe("when OpenAI is created enabled on the hosted deployment, which holds its own key", () => {
      /** @scenario "A managed marker does not switch on a provider LangWatch does not manage" */
      it("refuses with model_provider_credentials_required", async () => {
        const { app } = await appWith({
          isSaas: true,
          environment: { OPENAI_API_KEY: "sk-langwatch-system" },
        });

        expect(await codeOf(app.upsert(write({ customKeys: { MANAGED: "true" } }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
      });
    });
  });

  describe("given an organization LangWatch manages OpenAI for, on the hosted deployment", () => {
    const managedOpenAi = {
      isSaas: true,
      environment: { OPENAI_API_KEY: "sk-langwatch-system" },
      managedProviders: ["openai"],
    };

    describe("when OpenAI is created enabled with only the managed marker", () => {
      /** @scenario "A managed marker does not switch on a provider LangWatch does not manage" */
      it("saves it enabled", async () => {
        const { app } = await appWith({
          ...managedOpenAi,
          managedOrganizationIds: ["organization-1"],
        });

        const saved = await app.upsert(write({ customKeys: { MANAGED: "true" } }), CALLER);

        expect(saved.enabled).toBe(true);
      });
    });

    describe("when another organization creates OpenAI enabled with only the managed marker", () => {
      /** @scenario "A managed marker does not switch on a provider LangWatch does not manage" */
      it("refuses with model_provider_credentials_required", async () => {
        const { app } = await appWith({
          ...managedOpenAi,
          managedOrganizationIds: ["organization-2"],
        });

        expect(await codeOf(app.upsert(write({ customKeys: { MANAGED: "true" } }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
      });
    });
  });

  describe("given Codex, which signs in rather than takes a key", () => {
    describe("when it is created enabled before any sign-in", () => {
      /** @scenario "A provider cannot be switched on with no credential it can reach" */
      it("refuses with model_provider_credentials_required", async () => {
        const { app } = await appWith({});

        expect(await codeOf(app.upsert(write({ provider: "openai_codex" }), CALLER))).toBe(
          "model_provider_credentials_required",
        );
      });
    });
  });
});
