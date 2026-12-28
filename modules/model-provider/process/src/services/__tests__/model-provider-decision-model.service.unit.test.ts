/**
 * Which decision model a project's Instant Evals run on: the stored column, the organization's
 * flag and the provider row (ADR-182 decisions 4 and 5).
 * @see specs/model-providers/instant-evals-decision-model.feature
 */
import {
  defaultJudgeModelOf,
  LANGWATCH_DECISION_MODEL_ID,
  ModelNotConfiguredError,
  ModelRestrictedForFeatureError,
  type ModelProvider,
  type ModelProviderResolution,
} from "@langwatch/model-provider-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ModelProviderDecisionModelService } from "../model-provider-decision-model.service.ts";

const OPENAI_DECISIONS = "openai/decisions:gpt-6-luna";
const INCEPTION_DECISIONS = "inception/decisions:mercury-decide";
const RETIRED_TYPESAFE_JEV = "typesafe/decisions:jev-1.14.0";
const UNSET_ERROR = {
  feature: { featureKey: "instant_eval.judge", role: "INSTANT_EVALS" as const },
  rest: { featureDisplayName: "Instant Evals", projectId: "proj_1" },
};

function resolutionOf(model: string): ModelProviderResolution {
  return {
    model,
    source: "role_default",
    scope: "organization",
    feature: {
      key: "instant_eval.judge",
      role: "INSTANT_EVALS",
      displayName: "Instant Evals",
      description: "",
    },
  };
}

function openAiRow(): ModelProvider {
  const at = new Date(0);
  return {
    id: "mp_1",
    organizationId: "org_1",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: [],
    customKeys: { OPENAI_API_KEY: "customer-key" },
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: at,
    updatedAt: at,
  };
}

function harness({
  stored,
  isFlagOn = true,
  isJudgePreviewOn = false,
  row = openAiRow(),
  rowsByProvider,
  rowsByScope = {},
  scopesOrganizationId = "org_1",
}: {
  /** The column value, or the error resolving it throws. */
  stored: string | Error;
  isFlagOn?: boolean;
  isJudgePreviewOn?: boolean;
  row?: ModelProvider | null;
  /** When given, answers per provider instead of the one `row`; an absent provider has no row. */
  rowsByProvider?: Readonly<Record<string, ModelProvider>>;
  /** What each Default models scope's own chain holds, keyed `TYPE:id`, then by provider. */
  rowsByScope?: Readonly<Record<string, Readonly<Record<string, ModelProvider>>>>;
  /** The organization the asked scopes belong to. */
  scopesOrganizationId?: string;
}) {
  const lookups: string[] = [];
  const providerLookups: string[] = [];
  let nowMs = 0;
  const service = ModelProviderDecisionModelService.create({
    resolution: {
      resolve: async ({ projectId }) => {
        lookups.push(projectId);
        if (stored instanceof Error) throw stored;
        return resolutionOf(stored);
      },
    },
    scopes: {
      getProjectContext: async (projectId) => ({
        projectId,
        projectName: "Project",
        teamId: "team_1",
        organizationId: "org_1",
        organizationName: "Org",
      }),
      getOrganizationIdForScopes: async () => scopesOrganizationId,
    },
    findProviderForProject: async ({ provider }) => {
      providerLookups.push(provider);
      return rowsByProvider ? (rowsByProvider[provider] ?? null) : row;
    },
    findProviderForScope: async ({ scope, provider }) => {
      providerLookups.push(`${scope.scopeType}:${scope.scopeId}:${provider}`);
      return rowsByScope[`${scope.scopeType}:${scope.scopeId}`]?.[provider] ?? null;
    },
    isOwnModelAllowed: async () => isFlagOn,
    isJudgePreviewAllowed: async () => isJudgePreviewOn,
    now: () => Temporal.Instant.fromEpochMilliseconds(nowMs),
  });
  return {
    service,
    lookups,
    providerLookups,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

function rowOf({
  provider,
  customKeys,
}: {
  provider: string;
  customKeys: Readonly<Record<string, unknown>>;
}): ModelProvider {
  return { ...openAiRow(), provider, name: provider, customKeys };
}

describe("ModelProviderDecisionModelService.resolve", () => {
  describe("when the column is unset", () => {
    /** @scenario "An unset column runs on LangWatch Instant (preview)" */
    it("answers langwatch", async () => {
      const { service } = harness({
        stored: new ModelNotConfiguredError({ ...UNSET_ERROR.feature, ...UNSET_ERROR.rest }),
      });

      expect(await service.resolve({ projectId: "proj_1" })).toEqual({ kind: "langwatch" });
    });
  });

  describe("when the stored model is no longer allowed for the feature", () => {
    it("reads as unset and answers langwatch", async () => {
      const { service } = harness({
        stored: new ModelRestrictedForFeatureError({
          ...UNSET_ERROR.feature,
          ...UNSET_ERROR.rest,
          restrictedModels: ["openai/gpt-5"],
        }),
      });

      expect(await service.resolve({ projectId: "proj_1" })).toEqual({ kind: "langwatch" });
    });
  });

  describe("when resolving the column fails for another reason", () => {
    it("throws rather than answering langwatch", async () => {
      const { service } = harness({ stored: new Error("database down") });

      await expect(service.resolve({ projectId: "proj_1" })).rejects.toThrow("database down");
    });

    it("does not keep the failure, so the next call asks again", async () => {
      const { service, lookups } = harness({ stored: new Error("database down") });

      await expect(service.resolve({ projectId: "proj_1" })).rejects.toThrow("database down");
      await expect(service.resolve({ projectId: "proj_1" })).rejects.toThrow("database down");

      expect(lookups).toEqual(["proj_1", "proj_1"]);
    });
  });

  describe("when the flag is off for the organization", () => {
    /** @scenario "With the flag off an own decision model is not run and not moved onto the billed model" */
    it("answers own_unavailable as not enabled, never langwatch", async () => {
      const { service } = harness({ stored: OPENAI_DECISIONS, isFlagOn: false });

      expect(await service.resolve({ projectId: "proj_1" })).toEqual({
        kind: "own_unavailable",
        model: OPENAI_DECISIONS,
        reason: "not_enabled",
      });
    });
  });

  describe("when the flag is on and the provider row has a key", () => {
    it("answers own with the catalogue's endpoint and the decrypted key", async () => {
      const { service } = harness({ stored: OPENAI_DECISIONS });

      expect(await service.resolve({ projectId: "proj_1" })).toMatchObject({
        kind: "own",
        model: OPENAI_DECISIONS,
        apiKey: "customer-key",
      });
    });
  });

  describe("when the flag is on and the project has no provider row", () => {
    it("answers own_unavailable as provider missing", async () => {
      const { service } = harness({ stored: OPENAI_DECISIONS, row: null });

      expect(await service.resolve({ projectId: "proj_1" })).toMatchObject({
        kind: "own_unavailable",
        reason: "provider_missing",
      });
    });
  });

  describe("when the same project is asked again", () => {
    it("shares one lookup across concurrent callers", async () => {
      const { service, lookups } = harness({ stored: OPENAI_DECISIONS });

      await Promise.all([
        service.resolve({ projectId: "proj_1" }),
        service.resolve({ projectId: "proj_1" }),
      ]);

      expect(lookups).toEqual(["proj_1"]);
    });

    it("answers from the first lookup within five seconds", async () => {
      const { service, lookups, advance } = harness({ stored: OPENAI_DECISIONS });

      await service.resolve({ projectId: "proj_1" });
      advance(4_999);
      await service.resolve({ projectId: "proj_1" });

      expect(lookups).toEqual(["proj_1"]);
    });

    /** @scenario "A saved decision model or key judges the next run" */
    it("asks again once five seconds have passed", async () => {
      const { service, lookups, advance } = harness({ stored: OPENAI_DECISIONS });

      await service.resolve({ projectId: "proj_1" });
      advance(5_001);
      await service.resolve({ projectId: "proj_1" });

      expect(lookups).toEqual(["proj_1", "proj_1"]);
    });
  });

  describe("when a caller picks a decision model of its own", () => {
    /** @scenario "A caller's own decision model pick is resolved instead of the column" */
    it("resolves the pick and never reads the project's column", async () => {
      const { service, lookups } = harness({
        stored: new ModelNotConfiguredError({ ...UNSET_ERROR.feature, ...UNSET_ERROR.rest }),
      });

      expect(await service.resolve({ projectId: "proj_1", model: OPENAI_DECISIONS })).toMatchObject(
        { kind: "own", model: OPENAI_DECISIONS, apiKey: "customer-key" },
      );
      expect(lookups).toEqual([]);
    });

    /** @scenario "A caller's pick with no key cannot run and is not moved onto the billed model" */
    it("answers own_unavailable for a pick whose provider has no row", async () => {
      const { service } = harness({ stored: OPENAI_DECISIONS, rowsByProvider: {} });

      expect(await service.resolve({ projectId: "proj_1", model: INCEPTION_DECISIONS })).toEqual({
        kind: "own_unavailable",
        model: INCEPTION_DECISIONS,
        reason: "provider_missing",
      });
    });

    /** @scenario "A caller's pick is refused without the flag" */
    it("answers own_unavailable as not enabled when the flag is off", async () => {
      const { service } = harness({
        stored: new ModelNotConfiguredError({ ...UNSET_ERROR.feature, ...UNSET_ERROR.rest }),
        isFlagOn: false,
      });

      expect(await service.resolve({ projectId: "proj_1", model: OPENAI_DECISIONS })).toEqual({
        kind: "own_unavailable",
        model: OPENAI_DECISIONS,
        reason: "not_enabled",
      });
    });

    /** @scenario "A caller picking LangWatch Instant (preview) runs on the hosted model" */
    it("answers langwatch for the hosted id, whatever the column holds", async () => {
      const { service, providerLookups } = harness({ stored: OPENAI_DECISIONS });

      expect(
        await service.resolve({ projectId: "proj_1", model: LANGWATCH_DECISION_MODEL_ID }),
      ).toEqual({ kind: "langwatch" });
      expect(providerLookups).toEqual([]);
    });

    /** @scenario "A caller's pick that is not a decision model is ignored" */
    it("falls back to the column for a value that is not a decision model", async () => {
      const { service, lookups } = harness({ stored: OPENAI_DECISIONS });

      expect(await service.resolve({ projectId: "proj_1", model: "openai/gpt-5.5" })).toMatchObject(
        { kind: "own", model: OPENAI_DECISIONS },
      );
      expect(lookups).toEqual(["proj_1"]);
    });

    /** @scenario "One caller's pick never answers for another caller" */
    it("keeps the pick out of the plain project answer", async () => {
      const { service } = harness({
        stored: new ModelNotConfiguredError({ ...UNSET_ERROR.feature, ...UNSET_ERROR.rest }),
      });

      await service.resolve({ projectId: "proj_1", model: OPENAI_DECISIONS });

      expect(await service.resolve({ projectId: "proj_1" })).toEqual({ kind: "langwatch" });
    });
  });
});

describe("ModelProviderDecisionModelService.listPickable", () => {
  /** @scenario "With the flag off only LangWatch Instant (preview) is offered" */
  it("offers the hosted model alone when the flag is off", async () => {
    const { service } = harness({ stored: OPENAI_DECISIONS, isFlagOn: false });

    expect(await service.listPickable({ projectId: "proj_1" })).toEqual([
      { value: LANGWATCH_DECISION_MODEL_ID, label: "LangWatch Instant (preview)" },
    ]);
  });

  /** @scenario "With the flag on the models that would run are offered" */
  it("offers the hosted model first, then only own models that would run", async () => {
    const { service } = harness({
      stored: OPENAI_DECISIONS,
      rowsByProvider: {
        openai: rowOf({ provider: "openai", customKeys: { OPENAI_API_KEY: "k" } }),
      },
    });

    const offered = await service.listPickable({ projectId: "proj_1" });

    expect(offered.map((model) => model.value)).toEqual([
      LANGWATCH_DECISION_MODEL_ID,
      OPENAI_DECISIONS,
    ]);
    expect(offered[1]?.label).toBe("OpenAI Decisions");
  });

  describe("given a provider whose setup does not say that the model answers there", () => {
    const azure = {
      AZURE_OPENAI_API_KEY: "k",
      AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
    };

    /** @scenario "A check chooses no model that may not answer where the provider is set up" */
    it.each([
      ["openai", { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "https://llm.acme.test/v1" }],
      ["openai", { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "https://eu.api.openai.com/v1" }],
      ["openai", { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "llm.acme.test" }],
      ["azure", azure],
    ])("offers the models of %s for a pick only", async (provider, customKeys) => {
      const { service } = harness({
        stored: OPENAI_DECISIONS,
        rowsByProvider: { [provider]: rowOf({ provider, customKeys }) },
      });

      const available = await service.listPickable({ projectId: "proj_1" });

      const own = available.filter(({ value }) => value.startsWith(`${provider}/`));
      expect(own.length).toBeGreaterThan(0);
      expect(own.every(({ onlyIfPicked }) => onlyIfPicked)).toBe(true);
      expect(
        defaultJudgeModelOf({ isSaas: false, column: { kind: "langwatch" }, available }),
      ).toEqual({ kind: "project_model" });
    });

    /** @scenario "A check chooses no model that may not answer where the provider is set up" */
    it("chooses the model of a second provider that is set up, or the one set for Instant Evals", async () => {
      const { service } = harness({
        stored: OPENAI_DECISIONS,
        rowsByProvider: {
          openai: rowOf({
            provider: "openai",
            customKeys: { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "https://llm.acme.test/v1" },
          }),
          azure: rowOf({
            provider: "azure",
            customKeys: { ...azure, AZURE_OPENAI_DECISIONS_DEPLOYMENT: "luna" },
          }),
        },
      });

      const available = await service.listPickable({ projectId: "proj_1" });

      expect(
        defaultJudgeModelOf({ isSaas: false, column: { kind: "langwatch" }, available }),
      ).toEqual({ kind: "decision", model: "azure/decisions:gpt-6-luna" });
      expect(
        defaultJudgeModelOf({
          isSaas: false,
          column: { kind: "own", model: OPENAI_DECISIONS },
          available,
        }),
      ).toEqual({ kind: "decision", model: OPENAI_DECISIONS });
    });

    it.each([
      ["openai", { OPENAI_API_KEY: "k" }, OPENAI_DECISIONS],
      ["openai", { OPENAI_API_KEY: "k", OPENAI_BASE_URL: " " }, OPENAI_DECISIONS],
      [
        "openai",
        { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "https://api.openai.com/v1" },
        OPENAI_DECISIONS,
      ],
      [
        "azure",
        { ...azure, AZURE_OPENAI_DECISIONS_DEPLOYMENT: "luna" },
        "azure/decisions:gpt-6-luna",
      ],
    ])("chooses the model of %s once its setup says so", async (provider, customKeys, model) => {
      const { service } = harness({
        stored: OPENAI_DECISIONS,
        rowsByProvider: { [provider]: rowOf({ provider, customKeys }) },
      });

      const available = await service.listPickable({ projectId: "proj_1" });

      expect(
        defaultJudgeModelOf({ isSaas: false, column: { kind: "langwatch" }, available }),
      ).toEqual({ kind: "decision", model });
    });
  });

  /** @scenario "A provider is asked for once however many of its models the catalogue holds" */
  it("asks a provider for its row once and offers both of its models", async () => {
    const { service, providerLookups } = harness({
      stored: OPENAI_DECISIONS,
      rowsByProvider: {
        perplexity: rowOf({ provider: "perplexity", customKeys: { PERPLEXITY_API_KEY: "k" } }),
      },
    });

    const offered = await service.listPickable({ projectId: "proj_1" });

    expect(offered.map((model) => model.value)).toEqual([
      LANGWATCH_DECISION_MODEL_ID,
      "perplexity/decisions:pplx-decider-v1.2",
      "perplexity/decisions:pplx-decider-flash-v1.2",
    ]);
    expect(providerLookups.filter((provider) => provider === "perplexity")).toEqual(["perplexity"]);
  });

  /** @scenario "A retired decision model is not offered for a new pick" */
  it("leaves the retired Jev models out, whatever keys the project holds", async () => {
    const { service } = harness({
      stored: OPENAI_DECISIONS,
      rowsByProvider: {
        typesafe: rowOf({ provider: "typesafe", customKeys: { TYPESAFE_API_KEY: "k" } }),
        openrouter: rowOf({ provider: "openrouter", customKeys: { OPENROUTER_API_KEY: "k" } }),
      },
    });

    const offered = (await service.listPickable({ projectId: "proj_1" })).map(
      (model) => model.value,
    );

    expect(offered).not.toContain(RETIRED_TYPESAFE_JEV);
    expect(offered).not.toContain("openrouter/decisions:typesafe/jev-1.14");
    expect(offered).toContain("openrouter/decisions:liquid/d1.1");
    expect(offered.some((value) => value.includes("jev"))).toBe(false);
  });
});

describe("ModelProviderDecisionModelService.resolve on a retired model", () => {
  /** @scenario "A judge already holding a retired decision model still runs" */
  it("still runs a column that holds one", async () => {
    const { service } = harness({
      stored: RETIRED_TYPESAFE_JEV,
      rowsByProvider: {
        typesafe: rowOf({ provider: "typesafe", customKeys: { TYPESAFE_API_KEY: "k" } }),
      },
    });

    expect(await service.resolve({ projectId: "proj_1" })).toMatchObject({
      kind: "own",
      model: RETIRED_TYPESAFE_JEV,
    });
  });
});

describe("ModelProviderDecisionModelService.listPickableForScopes", () => {
  const PROJECT_A = { scopeType: "PROJECT" as const, scopeId: "proj_a" };
  const PROJECT_B = { scopeType: "PROJECT" as const, scopeId: "proj_b" };
  const ORGANIZATION = { scopeType: "ORGANIZATION" as const, scopeId: "org_1" };
  const OPENAI_ON_A = {
    "PROJECT:proj_a": {
      openai: rowOf({ provider: "openai", customKeys: { OPENAI_API_KEY: "k" } }),
    },
  };

  /** @scenario "A config row offers the models its own scope runs, not the page's project" */
  it("offers a model the edited project's keys run while the page is on another project", async () => {
    const { service } = harness({ stored: OPENAI_DECISIONS, row: null, rowsByScope: OPENAI_ON_A });

    const offered = await service.listPickableForScopes({
      projectId: "proj_c",
      scopes: [PROJECT_A],
    });

    expect(offered.map((model) => model.value)).toEqual([
      LANGWATCH_DECISION_MODEL_ID,
      OPENAI_DECISIONS,
    ]);
  });

  /** @scenario "An organization row is not offered a key only one project holds" */
  it("offers the organization only LangWatch when the key sits on one project", async () => {
    const { service } = harness({ stored: OPENAI_DECISIONS, rowsByScope: OPENAI_ON_A });

    const offered = await service.listPickableForScopes({
      projectId: "proj_a",
      scopes: [ORGANIZATION],
    });

    expect(offered.map((model) => model.value)).toEqual([LANGWATCH_DECISION_MODEL_ID]);
  });

  /** @scenario "A config on several scopes is offered only what every scope runs" */
  it("drops a model one of the picked scopes cannot run", async () => {
    const { service } = harness({ stored: OPENAI_DECISIONS, rowsByScope: OPENAI_ON_A });

    const offered = await service.listPickableForScopes({
      projectId: "proj_a",
      scopes: [PROJECT_A, PROJECT_B],
    });

    expect(offered.map((model) => model.value)).toEqual([LANGWATCH_DECISION_MODEL_ID]);
  });

  /** @scenario "Scopes from another organization are refused" */
  it("refuses scopes of another organization", async () => {
    const { service } = harness({ stored: OPENAI_DECISIONS, scopesOrganizationId: "org_2" });

    await expect(
      service.listPickableForScopes({ projectId: "proj_a", scopes: [PROJECT_A] }),
    ).rejects.toMatchObject({ code: "model_provider_invalid" });
  });

  it("offers only LangWatch with the flag off, without reading a row", async () => {
    const { service, providerLookups } = harness({
      stored: OPENAI_DECISIONS,
      isFlagOn: false,
      rowsByScope: OPENAI_ON_A,
    });

    const offered = await service.listPickableForScopes({
      projectId: "proj_a",
      scopes: [PROJECT_A],
    });

    expect(offered.map((model) => model.value)).toEqual([LANGWATCH_DECISION_MODEL_ID]);
    expect(providerLookups).toEqual([]);
  });

  it("reads each provider once per scope", async () => {
    const { service, providerLookups } = harness({ stored: OPENAI_DECISIONS, rowsByScope: {} });

    await service.listPickableForScopes({ projectId: "proj_a", scopes: [PROJECT_A] });

    expect(providerLookups.length).toBe(new Set(providerLookups).size);
  });
});

describe("assertMayStore with LangWatch Judge (preview)", () => {
  const scopes = [{ scopeType: "ORGANIZATION" as const, scopeId: "org_1" }];
  const config = { JUDGE: "langwatch/judge-preview" };

  /** @scenario "Saving LangWatch Judge (preview) is refused where its flag is off" */
  it("refuses a new pick where the flag is off, saying it is not available yet", async () => {
    const { service } = harness({ stored: "openai/gpt-5.5" });

    await expect(
      service.assertMayStore({ organizationId: "org_1", config, scopes }),
    ).rejects.toThrow("LangWatch Judge (preview) is not available for this organization yet");
  });

  /** @scenario "Saving LangWatch Judge (preview) is refused where its flag is off" */
  it("lets a config that already held it save its other keys", async () => {
    const { service } = harness({ stored: "openai/gpt-5.5" });

    await expect(
      service.assertMayStore({
        organizationId: "org_1",
        config: { ...config, DEFAULT: "openai/gpt-5.5" },
        stored: config,
        scopes,
      }),
    ).resolves.toBeUndefined();
  });

  it("stores a new pick where the flag is on", async () => {
    const { service } = harness({ stored: "openai/gpt-5.5", isJudgePreviewOn: true });

    await expect(
      service.assertMayStore({ organizationId: "org_1", config, scopes }),
    ).resolves.toBeUndefined();
  });
});
