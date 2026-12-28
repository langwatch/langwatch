import {
  modelProviderExecutionSchema,
  type ModelProviderApi,
  type ModelProviderExecution,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ModelProviderEvaluatorModelCheckService } from "../model-provider-evaluator-model-check.service.ts";

function provider(overrides: Partial<ModelProviderExecution>): ModelProviderExecution {
  return modelProviderExecutionSchema.parse({
    id: "mp_openai",
    organizationId: "org-1",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: [],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    models: ["gpt-5-mini"],
    embeddingsModels: ["text-embedding-3-small"],
    isSystem: false,
    embeddingsUnsupported: false,
    ...overrides,
  });
}

function service(
  providers: Record<string, ModelProviderExecution>,
  findRowServingModel: ModelProviderApi["findRowServingModel"] = async () => null,
) {
  return ModelProviderEvaluatorModelCheckService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => providers,
      findRowServingModel,
    }),
  });
}

const REFUSAL = { code: "evaluator_config_error", meta: { reason: "model_not_enabled" } };

describe("ModelProviderEvaluatorModelCheckService", () => {
  const own = provider({ customModels: [{ id: "acme-judge", label: "Judge", type: "chat" }] });
  const check = (model: string, checked = service({ openai: own })) =>
    checked.assertEnabled({ projectId: "project-1", model });

  describe("given the project has no row for the provider", () => {
    it("refuses naming the provider", async () => {
      await expect(check("anthropic/claude")).rejects.toMatchObject({
        ...REFUSAL,
        message: "Provider anthropic is not configured",
      });
    });
  });

  describe("given the provider is disabled", () => {
    it("refuses", async () => {
      const disabled = service({ openai: provider({ enabled: false }) });

      await expect(check("openai/gpt-5-mini", disabled)).rejects.toMatchObject(REFUSAL);
    });
  });

  describe("given a Mistral provider and a saved id its catalogue list does not carry", () => {
    /** @scenario "An evaluation keeps a saved Mistral id the catalogue does not list" */
    it("accepts a -latest judge, and still refuses an OpenAI model outside its list", async () => {
      const mistral = service({
        mistral: provider({ provider: "mistral", models: ["mistral-5-nano"] }),
      });

      await expect(check("mistral/mistral-large-latest", mistral)).resolves.toBeUndefined();
      await expect(check("openai/gpt-4o")).rejects.toMatchObject(REFUSAL);
    });
  });

  describe("given an enabled provider", () => {
    it("refuses a model outside its list that no row serves", async () => {
      await expect(check("openai/gpt-4o")).rejects.toMatchObject(REFUSAL);
    });

    it("passes a listed model, a custom one and one another row serves", async () => {
      const served = service({ openai: own }, async () => ({}) as never);

      await expect(check("openai/gpt-5-mini")).resolves.toBeUndefined();
      await expect(check("openai/acme-judge")).resolves.toBeUndefined();
      await expect(check("openai/gpt-4o", served)).resolves.toBeUndefined();
    });

    it("refuses with the config error when the serving-row lookup fails", async () => {
      const failing = service({ openai: own }, async () => {
        throw new Error("database down");
      });

      await expect(check("openai/gpt-4o", failing)).rejects.toMatchObject(REFUSAL);
    });
  });
});
