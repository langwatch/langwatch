/**
 * The Inherit preview of a new config shows the roles saving keeps from the config it takes over
 * (specs/model-providers/model-default-config-cascade.feature).
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  ModelDefaultScope,
  ModelProviderApiKeyValidation,
  ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderRepositories } from "../../../../repositories/memory/memory.model-provider.repositories.ts";
import type { ModelProviderRepository } from "../../../../repositories/model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "../../../../services/model-provider-authorization.service.ts";
import type { ModelProviderScopeService } from "../../../../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../../../../services/model-provider-write-authorization.service.ts";
import { PrefixedModelProviderIdService } from "../../../../services/prefixed-model-provider-id.service.ts";
import { ModelProviderCatalog } from "../../../../services/registry-model-provider-catalog.service.ts";
import { ModelProviderDefaultsWriteService } from "../model-provider-defaults-write.service.ts";
import { ModelProviderDefaultsService } from "../model-provider-defaults.service.ts";

/** The real catalog rules; only the network-facing members are inert. */
class OfflineModelProviderCatalog extends ModelProviderCatalog {
  systemProviders(): Promise<never[]> {
    return Promise.resolve([]);
  }
  validateApiKey(): Promise<ModelProviderApiKeyValidation> {
    return Promise.resolve({ valid: true });
  }
  testConnection(): Promise<ModelProviderCredentialVerdict> {
    throw new Error("not reached by a defaults read or write");
  }
  assertEndpointAllowed(): Promise<void> {
    return Promise.resolve();
  }
  pickExecutionValue(): string | null {
    return null;
  }
}

const ORGANIZATION_ID = "organization-1";
const ORGANIZATION: ModelDefaultScope = { scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID };
const PROJECT: ModelDefaultScope = { scopeType: "PROJECT", scopeId: "project-1" };
const OTHER_PROJECT: ModelDefaultScope = { scopeType: "PROJECT", scopeId: "project-2" };
const TEAM: ModelDefaultScope = { scopeType: "TEAM", scopeId: "team-1" };
const A = "openai/gpt-5-mini";
const B = "openai/gpt-5-nano";
const C = "openai/gpt-4.1-mini";
const D = "openai/gpt-5.5";
/** Stored before LANGY refused it: a Langy turn cannot call it. */
const NOT_FOR_LANGY = "openai/gpt-5-pro";

function stackOver() {
  const { defaults } = MemoryModelProviderRepositories.create();
  const catalog = new OfflineModelProviderCatalog();
  const scopes = createApiFixture<ModelProviderScopeService>({
    getProjectContext: async () => ({
      projectId: PROJECT.scopeId,
      projectName: "Web",
      teamId: "team-1",
      organizationId: ORGANIZATION_ID,
      organizationName: "ACME",
    }),
    listAvailableScopes: async () => ({
      organization: { id: ORGANIZATION_ID, name: "ACME" },
      teams: [{ id: "team-1", name: "Platform" }],
      projects: [
        { id: PROJECT.scopeId, name: "Web", teamId: "team-1" },
        { id: OTHER_PROJECT.scopeId, name: "Mobile", teamId: "team-1" },
      ],
    }),
    getProjectScopes: async () => [],
    getOrganizationIdForScope: async () => ORGANIZATION_ID,
    getOrganizationIdForScopes: async () => ORGANIZATION_ID,
  });
  const preview = ModelProviderDefaultsService.create({
    defaults,
    catalog,
    scopes,
    providers: createApiFixture<ModelProviderRepository>({ findForProject: async () => [] }),
    authorization: createApiFixture<ModelProviderAuthorizationService>(),
  });
  const writer = ModelProviderDefaultsWriteService.create({
    defaults,
    catalog,
    scopes,
    decisionModels: { assertMayStore: () => Promise.resolve() },
    writeAuthorization: ModelProviderWriteAuthorizationService.create(
      ModelProviderAuthorizationService.create(createApiFixture<AuthzApi>({}, "AuthzApi")),
    ),
    ids: PrefixedModelProviderIdService.create(),
  });
  return { preview, writer, defaults };
}

async function seed(
  writer: ModelProviderDefaultsWriteService,
  configs: { scope: ModelDefaultScope; config: Record<string, string> }[],
) {
  for (const { scope, config } of configs) {
    await writer.save({ config, scopes: [scope] });
  }
}

describe("ModelProviderDefaultsService.getInheritedValues", () => {
  describe("given a project with DEFAULT A and FAST B under an organization with FAST C", () => {
    const configs: { scope: ModelDefaultScope; config: Record<string, string> }[] = [
      { scope: ORGANIZATION, config: { FAST: C } },
      { scope: PROJECT, config: { DEFAULT: A, FAST: B } },
    ];

    describe("when a new config is started on that project", () => {
      /** @scenario "The Inherit preview of a new config shows the roles its scope keeps" */
      it("previews FAST as B, the model saving with only DEFAULT D keeps", async () => {
        const { preview, writer, defaults } = stackOver();
        await seed(writer, configs);

        const { inherited } = await preview.getInheritedValues({
          projectId: PROJECT.scopeId,
          scopes: [PROJECT],
        });
        await writer.save({ config: { DEFAULT: D }, scopes: [PROJECT] });
        const saved = await defaults.getByScope(PROJECT);

        expect(inherited.FAST).toMatchObject({ model: B, scope: "project" });
        expect(saved.config.FAST).toBe(inherited.FAST?.model);
        expect(saved.config.DEFAULT).toBe(D);
      });
    });

    describe("when that project's saved config is edited", () => {
      /** @scenario "Editing a saved config previews the wider scopes as before" */
      it("previews FAST from the organization, since an edit keeps nothing", async () => {
        const { preview, writer, defaults } = stackOver();
        await seed(writer, configs);
        const own = await defaults.getByScope(PROJECT);

        const { inherited } = await preview.getInheritedValues({
          projectId: PROJECT.scopeId,
          scopes: [PROJECT],
          excludeConfigId: own.id,
        });

        expect(inherited.FAST).toMatchObject({ model: C, scope: "organization" });
      });
    });
  });

  describe("given two projects, each with its own config, agreeing on FAST but not on DEFAULT", () => {
    describe("when a new config is started on both", () => {
      /** @scenario "The preview keeps a role only where every picked scope sets the same model" */
      it("previews the shared FAST as kept and DEFAULT from the wider scope, as saving does", async () => {
        const { preview, writer, defaults } = stackOver();
        await seed(writer, [
          { scope: ORGANIZATION, config: { DEFAULT: C } },
          { scope: PROJECT, config: { DEFAULT: A, FAST: B } },
          { scope: OTHER_PROJECT, config: { DEFAULT: D, FAST: B } },
        ]);

        const { inherited } = await preview.getInheritedValues({
          projectId: PROJECT.scopeId,
          scopes: [PROJECT, OTHER_PROJECT],
        });
        await writer.save({
          config: { EMBEDDINGS: "openai/text-embedding-3-small" },
          scopes: [PROJECT, OTHER_PROJECT],
        });
        const saved = await defaults.getByScope(PROJECT);

        expect(inherited.FAST).toMatchObject({ model: B, scope: "project" });
        expect(inherited.DEFAULT).toMatchObject({ model: C, scope: "organization" });
        expect(saved.config.FAST).toBe(B);
        expect(saved.config.DEFAULT).toBeUndefined();
      });
    });
  });

  describe("given a project with DEFAULT A and FAST B and its team with no config", () => {
    describe("when a new config is started on the project and the team", () => {
      /** @scenario "The preview keeps a role only where every picked scope sets the same model" */
      it("keeps nothing, so FAST previews and saves from the organization", async () => {
        const { preview, writer, defaults } = stackOver();
        await seed(writer, [
          { scope: ORGANIZATION, config: { FAST: C } },
          { scope: PROJECT, config: { DEFAULT: A, FAST: B } },
        ]);

        const { inherited } = await preview.getInheritedValues({
          projectId: PROJECT.scopeId,
          scopes: [PROJECT, TEAM],
        });
        await writer.save({ config: { DEFAULT: D }, scopes: [PROJECT, TEAM] });
        const saved = await defaults.getByScope(PROJECT);

        expect(inherited.FAST).toMatchObject({ model: C, scope: "organization" });
        expect(saved.config.FAST).toBeUndefined();
      });
    });
  });

  describe("given a project config holding a LANGY model no longer allowed for that role", () => {
    describe("when a new config with only FAST is started on that project", () => {
      /** @scenario "A kept role whose model that role no longer runs is dropped in the preview as in the save" */
      it("previews LANGY without it and keeps DEFAULT, as saving does", async () => {
        const { preview, writer, defaults } = stackOver();
        await seed(writer, [{ scope: ORGANIZATION, config: { FAST: C } }]);
        await defaults.save({
          id: "legacy-project-config",
          organizationId: ORGANIZATION_ID,
          config: { DEFAULT: A, LANGY: NOT_FOR_LANGY },
          scopes: [PROJECT],
          authorId: null,
        });

        const { inherited } = await preview.getInheritedValues({
          projectId: PROJECT.scopeId,
          scopes: [PROJECT],
        });
        await writer.save({ config: { FAST: D }, scopes: [PROJECT] });
        const saved = await defaults.getByScope(PROJECT);

        expect(saved.config.LANGY).toBeUndefined();
        expect(inherited.LANGY?.model).not.toBe(NOT_FOR_LANGY);
        expect(inherited.DEFAULT).toMatchObject({ model: A, scope: "project" });
        expect(saved.config.DEFAULT).toBe(A);
      });
    });
  });
});
