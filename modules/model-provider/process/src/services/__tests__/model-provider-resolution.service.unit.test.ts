// Two things are decided here: scope precedence for which model wins, and that a Codex model
// (licensed only for Langy and FAST assists) is stepped over elsewhere with a distinct reason
// from "you have not configured one" — the two send the customer to different places.

import {
  ModelNotConfiguredError,
  ModelProviderInvalidError,
  ModelRestrictedForFeatureError,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { ModelProviderResolutionService } from "../model-provider-resolution.service.ts";

const PLAYGROUND = "prompt.create_default";
const LANGY = "langy.chat";
const CODEX_MODEL = "openai_codex/gpt-5.6-terra";
const TOPIC_CLUSTERING = "analytics.topic_clustering_llm";
const TRACE_SEARCH = "traces.ai_search";
const SCENARIO_JUDGE = "scenarios.judge";

const feature = (key: string, role: string) => ({
  key,
  role,
  displayName: key,
  description: `the ${key} feature`,
});

function config(over: {
  scopeType: "PROJECT" | "TEAM" | "ORGANIZATION";
  scopeId: string;
  config: Record<string, string>;
  createdAt?: Date;
  id?: string;
}) {
  return {
    id: over.id ?? `config-${over.scopeType}-${over.scopeId}`,
    config: over.config,
    scopes: [{ scopeType: over.scopeType, scopeId: over.scopeId }],
    authorId: null,
    createdAt: over.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
  };
}

function resolverWith(options: {
  configs: ReturnType<typeof config>[];
  teamId?: string | null;
  organizationId?: string | null;
}) {
  return ModelProviderResolutionService.create({
    defaults: {
      findForOrganization: async () => options.configs,
      findForProject: async () => options.configs,
    },
    catalog: {
      defaultFeatures: () => [
        feature(LANGY, "LANGY"),
        feature(PLAYGROUND, "DEFAULT"),
        feature(SCENARIO_JUDGE, "JUDGE"),
        feature(TOPIC_CLUSTERING, "FAST"),
        feature(TRACE_SEARCH, "FAST"),
      ],
    },
    scopes: {
      getProjectContext: async () => ({
        teamId: options.teamId === undefined ? "team-1" : options.teamId,
        organizationId:
          options.organizationId === undefined ? "organization-1" : options.organizationId,
      }),
      getProjectScopes: async () => [],
    },
  } as never);
}

const resolve = (resolver: ModelProviderResolutionService, featureKey = PLAYGROUND) =>
  resolver.resolve({ projectId: "project-1", featureKey });

describe("ModelProviderResolutionService.resolve", () => {
  describe("given the same feature configured at every tier", () => {
    it("takes the project's choice", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { [PLAYGROUND]: "org-model" },
          }),
          config({ scopeType: "TEAM", scopeId: "team-1", config: { [PLAYGROUND]: "team-model" } }),
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "project-model" },
          }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({
        model: "project-model",
        scope: "project",
      });
    });

    it("falls to the team when the project has none", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { [PLAYGROUND]: "org-model" },
          }),
          config({ scopeType: "TEAM", scopeId: "team-1", config: { [PLAYGROUND]: "team-model" } }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({
        model: "team-model",
        scope: "team",
      });
    });

    it("falls to the organization when neither has one", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { [PLAYGROUND]: "org-model" },
          }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({
        model: "org-model",
        scope: "organization",
      });
    });
  });

  describe("given a feature override and a role default at the same tier", () => {
    it("takes the feature's own, and says which it was", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "specific-model", DEFAULT: "role-model" },
          }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({
        model: "specific-model",
        source: "feature_override",
      });
    });

    it("takes the role default when the feature has none", async () => {
      const resolver = resolverWith({
        configs: [
          config({ scopeType: "PROJECT", scopeId: "project-1", config: { DEFAULT: "role-model" } }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({
        model: "role-model",
        source: "role_default",
      });
    });
  });

  describe("given two configurations at the same tier", () => {
    it("takes the newer one", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            id: "older",
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "older-model" },
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          config({
            id: "newer",
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "newer-model" },
            createdAt: new Date("2026-06-01T00:00:00.000Z"),
          }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({ model: "newer-model" });
    });
  });

  describe("given a scenarios feature and nothing configured anywhere", () => {
    it("says the model is not configured, naming the feature from the catalogue", async () => {
      const failure = await resolve(resolverWith({ configs: [] }), "scenarios.judge").catch(
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ModelNotConfiguredError);
      expect(failure).toMatchObject({
        featureKey: "scenarios.judge",
        role: "JUDGE",
        projectId: "project-1",
      });
    });
  });

  describe("given a configuration belonging to another project", () => {
    it("does not consult it", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-other",
            config: { [PLAYGROUND]: "other-model" },
          }),
        ],
      });

      await expect(resolve(resolver)).rejects.toBeInstanceOf(ModelNotConfiguredError);
    });
  });

  describe("given a Codex model configured for a feature its licence does not cover", () => {
    const restricted = () =>
      resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: CODEX_MODEL },
          }),
        ],
      });

    it("refuses to run it", async () => {
      await expect(resolve(restricted())).rejects.toBeInstanceOf(ModelRestrictedForFeatureError);
    });

    it("says the model is restricted, not that nothing is configured", async () => {
      // The two send a customer to different places: one to change the model,
      // the other to set one at all.
      await expect(resolve(restricted())).rejects.not.toBeInstanceOf(ModelNotConfiguredError);
    });

    it("names the model that was refused", async () => {
      await expect(resolve(restricted())).rejects.toMatchObject({
        meta: expect.objectContaining({ restrictedModels: [CODEX_MODEL] }),
      });
    });
  });

  describe("given the same Codex model on a feature its licence does cover", () => {
    it("runs it", async () => {
      const resolver = resolverWith({
        configs: [
          config({ scopeType: "PROJECT", scopeId: "project-1", config: { [LANGY]: CODEX_MODEL } }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({ model: CODEX_MODEL });
    });
  });

  // Clustering names its topics in the evaluation service, which calls the
  // provider directly and has no road to Codex. The codex FAST default set by
  // the Codex setup must not reach it; because the skip happens at read
  // time, a project that stored that default earlier needs no migration.
  describe("given the FAST role default is a Codex model", () => {
    const codexFast = (extra: ReturnType<typeof config>[] = []) =>
      resolverWith({
        configs: [
          config({ scopeType: "PROJECT", scopeId: "project-1", config: { FAST: CODEX_MODEL } }),
          ...extra,
        ],
      });

    describe("when topic clustering resolves its model", () => {
      /** @scenario "Topic clustering never runs on a Codex coding default" */
      it("steps over the Codex default to a model set for clustering further up", async () => {
        const resolver = codexFast([
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { [TOPIC_CLUSTERING]: "openai/gpt-5-mini" },
          }),
        ]);

        await expect(resolve(resolver, TOPIC_CLUSTERING)).resolves.toMatchObject({
          model: "openai/gpt-5-mini",
          scope: "organization",
        });
      });

      /** @scenario "Topic clustering never runs on a Codex coding default" */
      it("reports the restriction when nothing else is set", async () => {
        await expect(resolve(codexFast(), TOPIC_CLUSTERING)).rejects.toMatchObject({
          code: "model_restricted_for_feature",
          meta: expect.objectContaining({ restrictedModels: [CODEX_MODEL] }),
        });
      });
    });

    describe("when a gateway-run fast assist resolves its model", () => {
      it("still runs on the Codex default", async () => {
        await expect(resolve(codexFast(), TRACE_SEARCH)).resolves.toMatchObject({
          model: CODEX_MODEL,
        });
      });
    });
  });

  describe("given Langy has no model of its own", () => {
    /** @scenario "An unset Langy column resolves to the Default model" */
    it("borrows the Default model", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "openai/gpt-5.5" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({
        model: "openai/gpt-5.5",
        source: "role_default",
        scope: "organization",
        feature: { key: LANGY },
      });
    });

    it("steps over a Default model a Langy turn cannot call", async () => {
      // gpt-5-pro takes only high reasoning effort; a Langy turn sends medium.
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { DEFAULT: "openai/gpt-5-pro" },
          }),
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "openai/gpt-5.5" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({ model: "openai/gpt-5.5" });
    });

    /** @scenario "An unset Langy with no Default model keeps the New prompt model" */
    it("keeps the New prompt model override when no Default is set", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "prompt-model" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({ model: "prompt-model" });
    });

    /** @scenario "A Default at any scope wins over the New prompt model override for Langy" */
    it("prefers a Default at any scope over the New prompt model override", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "prompt-model" },
          }),
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "org-default" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({ model: "org-default" });
    });

    /** @scenario "Langy is refused when its only Default is a model Langy cannot run" */
    it("refuses as restricted when the only Default is one a Langy turn cannot call", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "openai/gpt-5-pro" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).rejects.toMatchObject({
        code: "model_restricted_for_feature",
        meta: expect.objectContaining({ restrictedModels: ["openai/gpt-5-pro"] }),
      });
    });

    it("reports a borrowed New prompt model as a role default, not Langy's override", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "prompt-model" },
          }),
        ],
      });

      await expect(resolve(resolver, LANGY)).resolves.toMatchObject({
        model: "prompt-model",
        source: "role_default",
      });
    });

    /** @scenario "Langy's alternate model is one Langy can run" */
    it("never offers an alternate Langy cannot call", async () => {
      const resolver = resolverWith({
        configs: [
          config({ scopeType: "PROJECT", scopeId: "project-1", config: { LANGY: "langy-model" } }),
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "openai/gpt-5-pro" },
          }),
        ],
      });

      await expect(
        resolver.findAlternate({
          projectId: "project-1",
          featureKey: LANGY,
          skipFromScope: "project",
        }),
      ).rejects.toMatchObject({ code: "model_not_configured" });
    });

    /** @scenario "Langy refuses when neither Langy nor Default has a model" */
    it("still refuses when neither has one", async () => {
      const resolver = resolverWith({ configs: [] });

      await expect(resolve(resolver, LANGY)).rejects.toMatchObject({
        code: "model_not_configured",
      });
    });
  });

  describe("given the scenario judge, which reads the Judge column", () => {
    /** @scenario "A Judge pick resolves as the scenario judge model" */
    it("takes a Judge pick at a wider scope over the project's Default", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { JUDGE: "org-judge" },
          }),
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { DEFAULT: "project-default" },
          }),
        ],
      });

      await expect(resolve(resolver, SCENARIO_JUDGE)).resolves.toMatchObject({
        model: "org-judge",
        source: "role_default",
        scope: "organization",
      });
    });

    /** @scenario "An unset Judge column resolves to the Default model" */
    it("reads the Default column when Judge is unset at every scope", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "ORGANIZATION",
            scopeId: "organization-1",
            config: { DEFAULT: "org-default" },
          }),
        ],
      });

      await expect(resolve(resolver, SCENARIO_JUDGE)).resolves.toMatchObject({
        model: "org-default",
        scope: "organization",
      });
    });

    /** @scenario "A saved scenario judge override keeps winning" */
    it("keeps a pinned scenario judge override over the Default", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { DEFAULT: "project-default", [SCENARIO_JUDGE]: "pinned-judge" },
          }),
        ],
      });

      await expect(resolve(resolver, SCENARIO_JUDGE)).resolves.toMatchObject({
        model: "pinned-judge",
        source: "feature_override",
      });
    });

    it("refuses as not configured when neither Judge nor Default is set", async () => {
      const resolver = resolverWith({ configs: [] });

      await expect(resolve(resolver, SCENARIO_JUDGE)).rejects.toBeInstanceOf(
        ModelNotConfiguredError,
      );
    });

    it("offers the Default as the alternate when the project's Judge fails", async () => {
      const resolver = resolverWith({
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { JUDGE: "project-judge" },
          }),
          config({ scopeType: "TEAM", scopeId: "team-1", config: { DEFAULT: "team-default" } }),
        ],
      });

      await expect(
        resolver.findAlternate({
          projectId: "project-1",
          featureKey: SCENARIO_JUDGE,
          skipFromScope: "project",
        }),
      ).resolves.toMatchObject({ model: "team-default", scope: "team" });
    });
  });

  describe("given a feature key the catalogue does not know", () => {
    it("refuses it as invalid rather than as unconfigured", async () => {
      const resolver = resolverWith({ configs: [] });

      await expect(resolve(resolver, "not.a.feature")).rejects.toBeInstanceOf(
        ModelProviderInvalidError,
      );
    });
  });

  describe("given a project with no organization", () => {
    it("reads the defaults scoped to the project instead", async () => {
      const resolver = resolverWith({
        organizationId: null,
        teamId: null,
        configs: [
          config({
            scopeType: "PROJECT",
            scopeId: "project-1",
            config: { [PLAYGROUND]: "project-model" },
          }),
        ],
      });

      await expect(resolve(resolver)).resolves.toMatchObject({ model: "project-model" });
    });
  });
});
