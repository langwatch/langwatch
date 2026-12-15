// A default can be set at three scopes and more than once at each: the nearest scope wins, and
// within a scope the most recently created config does — both decide silently which model runs.

import { borrowedInheritKey, type ModelDefaultFeature } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { ModelDefaultRepository } from "../../../../repositories/model-default.repository.ts";
import type { ModelProviderRepository } from "../../../../repositories/model-provider.repository.ts";
import type { ModelProviderAuthorizationService } from "../../../../services/model-provider-authorization.service.ts";
import type { ModelProviderScopeService } from "../../../../services/model-provider-scope.service.ts";
import type { ModelProviderCatalog } from "../../../../services/registry-model-provider-catalog.service.ts";
import { ModelProviderDefaultsService } from "../model-provider-defaults.service.ts";

const FEATURES: ModelDefaultFeature[] = [
  { key: "prompt.create_default", role: "DEFAULT", displayName: "Prompts", description: "" },
  { key: "langy.chat", role: "LANGY", displayName: "Langy", description: "" },
  { key: "scenarios.judge", role: "JUDGE", displayName: "Scenario judge", description: "" },
];

const SCOPES = {
  organization: { id: "organization-1", name: "Acme" },
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: "project-1", name: "Web", teamId: "team-1" }],
};

type Config = {
  id: string;
  config: Record<string, string>;
  createdAt: Date;
  updatedAt?: Date;
  authorId: string | null;
  scopes: { scopeType: "PROJECT" | "TEAM" | "ORGANIZATION"; scopeId: string }[];
};

function config(
  id: string,
  scopeType: Config["scopes"][number]["scopeType"],
  scopeId: string,
  values: Record<string, string>,
  createdAt = new Date("2026-01-01T00:00:00.000Z"),
): Config {
  return { id, config: values, createdAt, authorId: null, scopes: [{ scopeType, scopeId }] };
}

function serviceOver(configs: Config[], providers = createApiFixture<ModelProviderRepository>()) {
  return ModelProviderDefaultsService.create({
    scopes: createApiFixture<ModelProviderScopeService>({
      getProjectContext: async () => ({
        projectId: "project-1",
        projectName: "Web",
        teamId: "team-1",
        organizationId: "organization-1",
        organizationName: "Acme",
      }),
      listAvailableScopes: async () => SCOPES,
      getProjectScopes: async () => [],
    }),
    defaults: createApiFixture<ModelDefaultRepository>({
      findForOrganization: async () => configs,
      findForProject: async () => configs,
    }),
    catalog: createApiFixture<ModelProviderCatalog>({
      defaultFeatures: () => FEATURES,
      // Identity: normalisation is the catalogue's business, not this one's.
      normalizeDefaultModel: ({ model }) => model,
    }),
    providers,
    authorization: createApiFixture<ModelProviderAuthorizationService>(),
  });
}

async function effectiveFor(configs: Config[]) {
  const snapshot = await serviceOver(configs).getSnapshot({ projectId: "project-1" });
  return snapshot.effective;
}

describe("ModelProviderDefaultsService precedence", () => {
  describe("given the same key set at more than one scope", () => {
    describe("when the default is resolved", () => {
      it("takes the project's over the team's and the organization's", async () => {
        const effective = await effectiveFor([
          config("c1", "ORGANIZATION", "organization-1", { "prompt.create_default": "org-model" }),
          config("c2", "TEAM", "team-1", { "prompt.create_default": "team-model" }),
          config("c3", "PROJECT", "project-1", { "prompt.create_default": "project-model" }),
        ]);

        expect(effective["prompt.create_default"]).toMatchObject({
          model: "project-model",
          scope: "project",
        });
      });

      it("takes the team's over the organization's when the project sets none", async () => {
        const effective = await effectiveFor([
          config("c1", "ORGANIZATION", "organization-1", { "prompt.create_default": "org-model" }),
          config("c2", "TEAM", "team-1", { "prompt.create_default": "team-model" }),
        ]);

        expect(effective["prompt.create_default"]).toMatchObject({
          model: "team-model",
          scope: "team",
        });
      });

      it("falls back to the organization's when neither nearer scope sets one", async () => {
        const effective = await effectiveFor([
          config("c1", "ORGANIZATION", "organization-1", { "prompt.create_default": "org-model" }),
        ]);

        expect(effective["prompt.create_default"]).toMatchObject({
          model: "org-model",
          scope: "organization",
        });
      });
    });
  });

  describe("given the same key set twice at one scope", () => {
    describe("when the default is resolved", () => {
      it("takes the config created most recently", async () => {
        const effective = await effectiveFor([
          config(
            "older",
            "PROJECT",
            "project-1",
            { "prompt.create_default": "old-model" },
            new Date("2026-01-01T00:00:00.000Z"),
          ),
          config(
            "newer",
            "PROJECT",
            "project-1",
            { "prompt.create_default": "new-model" },
            new Date("2026-06-01T00:00:00.000Z"),
          ),
        ]);

        expect(effective["prompt.create_default"]?.model).toBe("new-model");
      });
    });
  });

  describe("given a config belonging to another tenant's scope", () => {
    describe("when the default is resolved", () => {
      it("is not consulted, because the chain only names this project's scopes", async () => {
        const effective = await effectiveFor([
          config("theirs", "PROJECT", "someone-elses-project", {
            "prompt.create_default": "their-model",
          }),
        ]);

        expect(effective["prompt.create_default"]).toBeNull();
      });
    });
  });

  describe("given a value set under a feature key rather than a role", () => {
    describe("when the default is resolved", () => {
      it("records it as a feature override", async () => {
        const effective = await effectiveFor([
          config("c1", "PROJECT", "project-1", { "langy.chat": "chat-model" }),
        ]);

        expect(effective["langy.chat"]).toMatchObject({
          model: "chat-model",
          source: "feature_override",
        });
      });
    });
  });

  describe("given Langy, which reads the Default column when unset", () => {
    /** @scenario "The saved Langy default steps over a Default model Langy cannot run" */
    it("steps over a project Default a Langy turn cannot call", async () => {
      const service = serviceOver([
        config("c1", "PROJECT", "project-1", { DEFAULT: "openai/gpt-5-pro" }),
        config("c2", "ORGANIZATION", "organization-1", { DEFAULT: "openai/gpt-5.5" }),
      ]);

      await expect(
        service.getResolved({ projectId: "project-1", featureKey: "langy.chat" }),
      ).resolves.toMatchObject({ model: "openai/gpt-5.5", scope: "organization" });
    });

    /** @scenario "The drawer's Langy row inherits only a model Langy can run" */
    it("hands the drawer the wider Default Langy can run, past one it cannot", async () => {
      const service = serviceOver(
        [
          config("c1", "TEAM", "team-1", { DEFAULT: "openai/gpt-5-pro" }),
          config("c2", "ORGANIZATION", "organization-1", { DEFAULT: "openai/gpt-5.5" }),
        ],
        createApiFixture<ModelProviderRepository>({ findForProject: async () => [] }),
      );

      const { inherited } = await service.getInheritedValues({
        projectId: "project-1",
        scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
      });

      expect(inherited.DEFAULT).toMatchObject({ model: "openai/gpt-5-pro", scope: "team" });
      expect(inherited[borrowedInheritKey("LANGY", "DEFAULT")]).toMatchObject({
        model: "openai/gpt-5.5",
        scope: "organization",
      });
    });

    it("keeps the New prompt model override when no Default is set", async () => {
      const service = serviceOver([
        config("c1", "PROJECT", "project-1", { "prompt.create_default": "prompt-model" }),
      ]);

      await expect(
        service.getResolved({ projectId: "project-1", featureKey: "langy.chat" }),
      ).resolves.toMatchObject({ model: "prompt-model", source: "role_default" });
    });
  });

  describe("given the scenario judge, which reads the Judge column", () => {
    it("takes a Judge pick at a wider scope over the project's Default", async () => {
      const effective = await effectiveFor([
        config("c1", "ORGANIZATION", "organization-1", { JUDGE: "org-judge" }),
        config("c2", "PROJECT", "project-1", { DEFAULT: "project-default" }),
      ]);

      expect(effective["scenarios.judge"]).toMatchObject({
        model: "org-judge",
        scope: "organization",
      });
      expect(effective.JUDGE).toMatchObject({ model: "org-judge" });
    });

    it("reads the Default column when Judge is unset at every scope", async () => {
      const service = serviceOver([
        config("c1", "ORGANIZATION", "organization-1", { DEFAULT: "org-default" }),
      ]);

      await expect(
        service.getResolved({ projectId: "project-1", featureKey: "scenarios.judge" }),
      ).resolves.toMatchObject({ model: "org-default", scope: "organization" });
    });

    it("keeps a pinned scenario judge override over the Default", async () => {
      const effective = await effectiveFor([
        config("c1", "PROJECT", "project-1", {
          DEFAULT: "project-default",
          "scenarios.judge": "pinned-judge",
        }),
      ]);

      expect(effective["scenarios.judge"]).toMatchObject({
        model: "pinned-judge",
        source: "feature_override",
      });
    });
  });
});
