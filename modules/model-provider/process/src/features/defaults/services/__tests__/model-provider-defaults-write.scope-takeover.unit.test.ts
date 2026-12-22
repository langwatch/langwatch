/**
 * A new default-models config taking its scopes over from the config that held them
 * (specs/model-providers/model-default-config-cascade.feature).
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  ModelProviderApiKeyValidation,
  ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderRepositories } from "../../../../repositories/memory/memory.model-provider.repositories.ts";
import { ModelProviderAuthorizationService } from "../../../../services/model-provider-authorization.service.ts";
import { ModelProviderDecisionModelService } from "../../../../services/model-provider-decision-model.service.ts";
import { ModelProviderScopeService } from "../../../../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../../../../services/model-provider-write-authorization.service.ts";
import { PrefixedModelProviderIdService } from "../../../../services/prefixed-model-provider-id.service.ts";
import { ModelProviderCatalog } from "../../../../services/registry-model-provider-catalog.service.ts";
import { ModelProviderDefaultsWriteService } from "../model-provider-defaults-write.service.ts";

/** The real catalog rules; only the network-facing members are inert. */
class OfflineModelProviderCatalog extends ModelProviderCatalog {
  systemProviders(): Promise<never[]> {
    return Promise.resolve([]);
  }
  validateApiKey(): Promise<ModelProviderApiKeyValidation> {
    return Promise.resolve({ valid: true });
  }
  testConnection(): Promise<ModelProviderCredentialVerdict> {
    throw new Error("not reached by a defaults write");
  }
  assertEndpointAllowed(): Promise<void> {
    return Promise.resolve();
  }
  pickExecutionValue(): string | null {
    return null;
  }
}

const ORGANIZATION = "organization-1";
const PROJECT = { scopeType: "PROJECT" as const, scopeId: "project-1" };
const OTHER_PROJECT = { scopeType: "PROJECT" as const, scopeId: "project-2" };
const MINI = "openai/gpt-5-mini";
const EMBEDDING_SMALL = "openai/text-embedding-3-small";

async function writerOver(
  stored: { id: string; config: Record<string, string> }[],
  decisionModels?: Pick<ModelProviderDecisionModelService, "assertMayStore">,
) {
  const storeChecks: Parameters<ModelProviderDecisionModelService["assertMayStore"]>[0][] = [];
  const { defaults } = MemoryModelProviderRepositories.create();
  for (const { id, config } of stored) {
    await defaults.save({
      id,
      organizationId: ORGANIZATION,
      config,
      scopes: [PROJECT],
      authorId: null,
    });
  }
  const scopes = ModelProviderScopeService.create({
    projects: createApiFixture<ProjectApi>(
      {
        getWithTeam: async (projectId: string) =>
          ({ id: projectId, team: { organizationId: ORGANIZATION } }) as Awaited<
            ReturnType<ProjectApi["getWithTeam"]>
          >,
      },
      "ProjectApi",
    ),
    organizations: createApiFixture<OrganizationApi>({}, "OrganizationApi"),
  });
  const writer = ModelProviderDefaultsWriteService.create({
    decisionModels: decisionModels ?? {
      assertMayStore: (input) => {
        storeChecks.push(input);
        return Promise.resolve();
      },
    },
    defaults,
    catalog: new OfflineModelProviderCatalog(),
    writeAuthorization: ModelProviderWriteAuthorizationService.create(
      ModelProviderAuthorizationService.create(createApiFixture<AuthzApi>({}, "AuthzApi")),
    ),
    ids: PrefixedModelProviderIdService.create(),
    scopes,
  });
  return { writer, defaults, storeChecks };
}

describe("ModelProviderDefaultsWriteService.save", () => {
  describe("given a project config holding the provider's default model", () => {
    describe("when a new config with only EMBEDDINGS is saved on that project", () => {
      /** @scenario "A new config that sets only some roles keeps the roles its scope already had" */
      it("keeps DEFAULT next to the new EMBEDDINGS", async () => {
        const { writer, defaults } = await writerOver([
          { id: "config-provider", config: { DEFAULT: MINI } },
        ]);

        await writer.save({ config: { EMBEDDINGS: EMBEDDING_SMALL }, scopes: [PROJECT] });

        expect((await defaults.getByScope(PROJECT)).config).toEqual({
          DEFAULT: MINI,
          EMBEDDINGS: EMBEDDING_SMALL,
        });
      });
    });
  });

  describe("given a project config holding DEFAULT and FAST", () => {
    describe("when a new config sets another DEFAULT", () => {
      /** @scenario "A new config's own value wins over the one its scope had" */
      it("takes the new DEFAULT and keeps FAST", async () => {
        const { writer, defaults } = await writerOver([
          { id: "config-old", config: { DEFAULT: MINI, FAST: "openai/gpt-5-nano" } },
        ]);

        await writer.save({ config: { DEFAULT: "openai/gpt-5.5" }, scopes: [PROJECT] });

        expect((await defaults.getByScope(PROJECT)).config).toEqual({
          DEFAULT: "openai/gpt-5.5",
          FAST: "openai/gpt-5-nano",
        });
      });
    });
  });

  describe("given one project with a DEFAULT and another with no config", () => {
    describe("when a new config with only EMBEDDINGS is saved on both", () => {
      /** @scenario "A role is kept only where every scope of the new config had it" */
      it("carries no DEFAULT over to the project that had none", async () => {
        const { writer, defaults } = await writerOver([
          { id: "config-provider", config: { DEFAULT: MINI } },
        ]);

        await writer.save({
          config: { EMBEDDINGS: EMBEDDING_SMALL },
          scopes: [PROJECT, OTHER_PROJECT],
        });

        expect((await defaults.getByScope(OTHER_PROJECT)).config).toEqual({
          EMBEDDINGS: EMBEDDING_SMALL,
        });
        expect((await defaults.getByScope(PROJECT)).config).toEqual({
          EMBEDDINGS: EMBEDDING_SMALL,
        });
      });
    });
  });

  describe("given a config holding DEFAULT and EMBEDDINGS", () => {
    describe("when it is updated by id with only EMBEDDINGS", () => {
      /** @scenario "Editing a config by id keeps its keys as written" */
      it("drops DEFAULT, since an edit by id replaces the keys", async () => {
        const { writer, defaults } = await writerOver([
          { id: "config-1", config: { DEFAULT: MINI, EMBEDDINGS: EMBEDDING_SMALL } },
        ]);

        await writer.save({
          id: "config-1",
          config: { EMBEDDINGS: "openai/text-embedding-3-large" },
        });

        expect((await defaults.getById("config-1")).config).toEqual({
          EMBEDDINGS: "openai/text-embedding-3-large",
        });
      });
    });
  });

  describe("given a project config holding a model that may need a flag to be stored", () => {
    describe("when a new config with only EMBEDDINGS is saved on that project", () => {
      /** @scenario "A role a new config keeps from its scope is checked as kept, not as a new pick" */
      it("hands the kept role to the store check as already stored", async () => {
        const { writer, storeChecks } = await writerOver([
          { id: "config-provider", config: { DEFAULT: MINI } },
        ]);

        await writer.save({ config: { EMBEDDINGS: EMBEDDING_SMALL }, scopes: [PROJECT] });

        expect(storeChecks[0]).toMatchObject({
          config: { DEFAULT: MINI, EMBEDDINGS: EMBEDDING_SMALL },
          stored: { DEFAULT: MINI },
          storedScopes: [PROJECT],
        });
      });
    });
  });

  describe("given a project config holding LangWatch Judge (preview) whose flag is now off", () => {
    const JUDGE_PREVIEW = "langwatch/judge-preview";
    const flagsOff = () =>
      ModelProviderDecisionModelService.create({
        resolution: { resolve: () => Promise.reject(new Error("not reached")) },
        scopes: {
          getProjectContext: () => Promise.reject(new Error("not reached")),
          getOrganizationIdForScopes: async () => ORGANIZATION,
        },
        findProviderForProject: async () => null,
        findProviderForScope: async () => null,
        isOwnModelAllowed: async () => false,
        isJudgePreviewAllowed: async () => false,
      });

    describe("when a new config with only EMBEDDINGS is saved on that project", () => {
      /** @scenario "A role a new config keeps from its scope is checked as kept, not as a new pick" */
      it("accepts the save and keeps the judge the person did not touch", async () => {
        const { writer, defaults } = await writerOver(
          [{ id: "config-old", config: { DEFAULT: MINI, JUDGE: JUDGE_PREVIEW } }],
          flagsOff(),
        );

        await writer.save({ config: { EMBEDDINGS: EMBEDDING_SMALL }, scopes: [PROJECT] });

        expect((await defaults.getByScope(PROJECT)).config).toMatchObject({
          JUDGE: JUDGE_PREVIEW,
          EMBEDDINGS: EMBEDDING_SMALL,
        });
      });
    });

    describe("when the new config picks that judge on a project that never held it", () => {
      /** @scenario "A role a new config keeps from its scope is checked as kept, not as a new pick" */
      it("still refuses the new pick", async () => {
        const { writer } = await writerOver([], flagsOff());

        await expect(
          writer.save({ config: { JUDGE: JUDGE_PREVIEW }, scopes: [OTHER_PROJECT] }),
        ).rejects.toMatchObject({ code: "validation_error" });
      });
    });
  });
});
