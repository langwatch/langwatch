// A model provider records, once at creation, the person and API key it descends from, and a
// suspended organisation creates none (ADR-210).
// Spec: modules/model-provider/specs/model-provider-lineage.feature

import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { ProjectNotFoundError } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { UnavailableModelProviderCredentialProbeService } from "../../features/credential-probe/services/unavailable-model-provider-credential-probe.service.ts";
import { MemoryModelProviderDatabase } from "../../repositories/memory/memory.model-provider.database.ts";
import { MemoryModelProviderRepository } from "../../repositories/memory/memory.model-provider.repository.ts";
import { ModelProviderCommandService } from "../model-provider-command.service.ts";
import { ModelProviderKeysService } from "../model-provider-keys.service.ts";
import { RegistryModelProviderCatalogService } from "../registry-model-provider-catalog.service.ts";
import { UnmanagedModelProviderGatewayService } from "../unmanaged-model-provider-gateway.service.ts";

const SERVICE_KEY = { id: "key_service", userId: null, lineageUserId: "alice" } as ApiKey;
const PROJECT_SCOPE = [{ scopeType: "PROJECT" as const, scopeId: "project-1" }];

function harness({ organization = true }: { organization?: boolean } = {}) {
  const repository = MemoryModelProviderRepository.create({
    database: MemoryModelProviderDatabase.create(),
  });
  const create = vi.spyOn(repository, "create");
  const update = vi.spyOn(repository, "update");
  const getStanding = vi.fn<AuthzApi["getStanding"]>(async () => ({ person: true, organization }));
  const service = ModelProviderCommandService.create({
    repository,
    scopes: {
      getProjectScopes: async () => {
        throw new ProjectNotFoundError();
      },
      getAnchorOrganizationId: async () => "organization-1",
      getOrganizationIdForScopes: async () => "organization-1",
    },
    catalog: RegistryModelProviderCatalogService.create({
      managed: UnmanagedModelProviderGatewayService.create(),
      probe: UnavailableModelProviderCredentialProbeService.create(),
      systemProviderEnvironment: {},
      isSaas: false,
    }),
    ids: { generate: () => "provider-1" },
    onboardingDefaults: { seed: async () => {} },
    writeAuthorization: {
      assertCanWrite: async () => {},
      assertPassesOwnerOnlyRule: async () => {},
    },
    credentialPolicy: ModelProviderKeysService.create(),
    standing: createApiFixture<AuthzApi>({ getStanding }),
    apiKeys: createApiFixture<ApiKeyApi>({
      findById: async ({ id }) => (id === SERVICE_KEY.id ? SERVICE_KEY : null),
    }),
    privateEndpoints: { bindingsForOrganization: async () => [] },
  } as never);

  return { service, create, update, getStanding };
}

async function codeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return HandledError.isHandled(error) ? error.code : error;
  }
  return null;
}

describe("a model provider's lineage", () => {
  describe("when an API key creates a model provider", () => {
    /** @scenario A model provider made through an API key records that key and its person */
    it("records the key's person and the key", async () => {
      const { service, create } = harness();

      await service.upsert({
        projectId: "project-1",
        provider: "openai",
        enabled: true,
        scopes: PROJECT_SCOPE,
        customKeys: { OPENAI_API_KEY: "sk-invented" },
        requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
      });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: "provider-1" }), {
        userId: "alice",
        apiKeyId: SERVICE_KEY.id,
      });
    });
  });

  describe("when a signed-in person creates a model provider", () => {
    /** @scenario A model provider made by a signed-in person records that person */
    it("records that person and no requesting key", async () => {
      const { service, create } = harness();

      await service.upsert({
        projectId: "project-1",
        provider: "openai",
        enabled: true,
        scopes: PROJECT_SCOPE,
        customKeys: { OPENAI_API_KEY: "sk-invented" },
        actorId: "bob",
      });

      expect(create).toHaveBeenCalledWith(expect.anything(), { userId: "bob", apiKeyId: null });
    });
  });

  describe("when an existing model provider is updated", () => {
    /** @scenario An update leaves a model provider's lineage alone */
    it("writes no lineage", async () => {
      const { service, create, update } = harness();
      await service.upsert({
        projectId: "project-1",
        provider: "openai",
        enabled: true,
        scopes: PROJECT_SCOPE,
        customKeys: { OPENAI_API_KEY: "sk-invented" },
        actorId: "bob",
      });

      await service.upsert({
        id: "provider-1",
        projectId: "project-1",
        provider: "openai",
        enabled: false,
        requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0]).toHaveLength(1);
    });
  });
});

describe("a suspended organisation", () => {
  describe("when a model provider is created where nobody stands", () => {
    /** @scenario A suspended organisation creates no model provider by any route */
    it("refuses with organization_suspended and writes nothing", async () => {
      const { service, create, getStanding } = harness({ organization: false });

      expect(
        await codeOf(() =>
          service.upsert({
            projectId: "project-1",
            provider: "openai",
            enabled: true,
            scopes: PROJECT_SCOPE,
            customKeys: { OPENAI_API_KEY: "sk-invented" },
            actorId: "bob",
          }),
        ),
      ).toBe("organization_suspended");
      expect(create).not.toHaveBeenCalled();
      expect(getStanding).toHaveBeenCalledWith({ organizationId: "organization-1", userId: null });
    });
  });
});
