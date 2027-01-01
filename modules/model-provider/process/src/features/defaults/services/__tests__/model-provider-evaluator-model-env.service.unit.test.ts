import {
  llmModels,
  modelProviderExecutionSchema,
  type ModelProviderApi,
  type ModelProviderExecution,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ModelProviderEvaluatorModelEnvService } from "../model-provider-evaluator-model-env.service.ts";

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
  call: Awaited<ReturnType<ModelProviderApi["prepareLangevalsExecution"]>> = {
    parameters: { model: "openai/gpt-5-mini", api_key: "sk-test" },
    headers: {},
  },
) {
  return ModelProviderEvaluatorModelEnvService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => providers,
      findRowServingModel,
      prepareLangevalsExecution: async () => call,
    }),
    environment: {},
  });
}

const base = { projectId: "project-1", embeddings: false } as const;

describe("ModelProviderEvaluatorModelEnvService", () => {
  describe("given the project has no row for the provider", () => {
    it("refuses with the evaluator config code", async () => {
      await expect(
        service({}).prepare({ ...base, model: "openai/gpt-5-mini" }),
      ).rejects.toMatchObject({
        code: "evaluator_config_error",
        message: "Provider openai is not configured",
      });
    });
  });

  describe("given the provider is disabled", () => {
    it("refuses with the evaluator config code", async () => {
      await expect(
        service({ openai: provider({ enabled: false }) }).prepare({
          ...base,
          model: "openai/gpt-5-mini",
        }),
      ).rejects.toMatchObject({ code: "evaluator_config_error" });
    });
  });

  describe("given the model is outside the list and no row serves it", () => {
    it("refuses with the evaluator config code", async () => {
      await expect(
        service({ openai: provider({}) }).prepare({ ...base, model: "openai/gpt-4o" }),
      ).rejects.toMatchObject({ code: "evaluator_config_error" });
    });
  });

  describe("given a Mistral provider and a saved id its catalogue list does not carry", () => {
    const mistral = provider({
      id: "mp_mistral",
      provider: "mistral",
      name: "Mistral",
      models: ["mistral-5-nano"],
      embeddingsModels: ["codestral-embed-2505"],
    });

    /** @scenario An evaluation keeps a saved Mistral id the catalogue does not list */
    it("accepts a -latest judge and a short embeddings name, as before the list was filled", async () => {
      await expect(
        service({ mistral }).assertEnabled({
          projectId: "project-1",
          model: "mistral/mistral-large-latest",
        }),
      ).resolves.toBeUndefined();
      await expect(
        service({ mistral }).prepare({
          projectId: "project-1",
          model: "mistral/codestral-embed",
          embeddings: true,
        }),
      ).resolves.toMatchObject({ env: expect.any(Object) });
      await expect(
        service({ openai: provider({}) }).assertEnabled({
          projectId: "project-1",
          model: "openai/gpt-4o",
        }),
      ).rejects.toMatchObject({ code: "evaluator_config_error" });
    });
  });

  describe("given a caller that only checks a judge model", () => {
    it("refuses what prepare refuses, and passes a listed, a custom and a served model", async () => {
      const own = provider({ customModels: [{ id: "acme-judge", label: "Judge", type: "chat" }] });
      const checked = service({ openai: own });
      const check = (model: string) => checked.assertEnabled({ projectId: "project-1", model });
      const refusal = { code: "evaluator_config_error", meta: { reason: "model_not_enabled" } };

      await expect(check("openai/gpt-4o")).rejects.toMatchObject(refusal);
      await expect(check("anthropic/claude")).rejects.toMatchObject(refusal);
      await expect(check("openai/gpt-5-mini")).resolves.toBeUndefined();
      await expect(check("openai/acme-judge")).resolves.toBeUndefined();
      const served = service({ openai: own }, async () => ({}) as never);
      await expect(
        served.assertEnabled({ projectId: "project-1", model: "openai/gpt-4o" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("given a caller that already read the providers", () => {
    it("checks the model against those and reads none", async () => {
      const checked = ModelProviderEvaluatorModelEnvService.create({
        modelProviders: createApiFixture<ModelProviderApi>({}),
        environment: {},
      });
      const providers = { openai: provider({}), azure: provider({ enabled: false }) };
      const check = (model: string) =>
        checked.assertEnabled({ projectId: "project-1", model, providers });

      await expect(check("openai/gpt-5-mini")).resolves.toBeUndefined();
      await expect(check("azure/gpt-5-mini")).rejects.toMatchObject({
        code: "evaluator_config_error",
      });
    });
  });

  describe("given the serving-row lookup fails", () => {
    it("refuses with the config error, not the lookup failure", async () => {
      await expect(
        service({ openai: provider({}) }, async () => {
          throw new Error("database down");
        }).prepare({ ...base, model: "openai/gpt-4o" }),
      ).rejects.toMatchObject({ code: "evaluator_config_error" });
    });
  });

  describe("given a listed chat model with generation settings", () => {
    it("prefixes the parameters and clamps max_tokens to the custom ceiling", async () => {
      const { env } = await service({
        openai: provider({
          customModels: [{ id: "gpt-5-mini", label: "mini", type: "chat", maxTokens: 100 }],
        }),
      }).prepare({
        ...base,
        model: "openai/gpt-5-mini",
        settings: { temperature: 0.2, max_tokens: 5000, seed: null },
      });

      expect(env).toEqual({
        X_LITELLM_model: "openai/gpt-5-mini",
        X_LITELLM_api_key: "sk-test",
        X_LITELLM_temperature: "0.2",
        X_LITELLM_max_tokens: "100",
      });
    });
  });

  describe("given an evaluator whose settings carry temperature 1, top_p 1 and max_tokens 64000", () => {
    /** @scenario Configured generation parameters reach the evaluator engine */
    it("carries the whitelisted parameters as configured and drops a key outside the whitelist", async () => {
      const { env } = await service({ openai: provider({}) }).prepare({
        ...base,
        model: "openai/gpt-5-mini",
        settings: { temperature: 1, top_p: 1, max_tokens: 64000, unlisted_param: "leak" },
      });

      expect(env).toMatchObject({
        X_LITELLM_temperature: "1",
        X_LITELLM_top_p: "1",
        X_LITELLM_max_tokens: "64000",
      });
      expect(Object.keys(env)).not.toContain("X_LITELLM_unlisted_param");
      expect(Object.values(env)).not.toContain("leak");
    });
  });

  describe("given a Vertex AI row serving a catalogued Gemini model and a tuned endpoint", () => {
    const vertex = provider({
      id: "mp_vertex",
      provider: "vertex_ai",
      name: "Vertex AI",
      models: ["gemini-2.5-pro", "my-tuned-endpoint"],
    });
    const prepare = async (model: string, maxTokens?: number) =>
      (
        await service({ vertex_ai: vertex }).prepare({
          ...base,
          model,
          settings: maxTokens === undefined ? {} : { max_tokens: maxTokens },
        })
      ).env;

    /** @scenario "An evaluator's max tokens fits the model it runs on, Vertex AI included" */
    it("sends nothing when max tokens is not set, and a set value held to the model's limit", async () => {
      expect(await prepare("vertex_ai/my-tuned-endpoint")).not.toHaveProperty(
        "X_LITELLM_max_tokens",
      );
      expect(await prepare("vertex_ai/gemini-2.5-pro")).not.toHaveProperty("X_LITELLM_max_tokens");
      expect(await prepare("vertex_ai/gemini-2.5-pro", 128000)).toMatchObject({
        X_LITELLM_max_tokens: String(
          llmModels.models["gemini/gemini-2.5-pro"]!.maxCompletionTokens,
        ),
      });
      expect(await prepare("vertex_ai/my-tuned-endpoint", 4000)).toMatchObject({
        X_LITELLM_max_tokens: "4000",
      });
    });
  });

  describe("given an embeddings model", () => {
    it("prefixes with the embeddings namespace", async () => {
      const { env } = await service({ openai: provider({}) }).prepare({
        ...base,
        embeddings: true,
        model: "openai/text-embedding-3-small",
      });

      expect(env).toMatchObject({
        X_LITELLM_EMBEDDINGS_model: "openai/gpt-5-mini",
        X_LITELLM_EMBEDDINGS_api_key: "sk-test",
      });
    });
  });

  describe("given an embeddings model whose provider cannot serve it", () => {
    const azure = provider({ id: "mp_azure", provider: "azure", name: "Azure" });
    const embeddings = {
      ...base,
      embeddings: true,
      model: "openai/text-embedding-ada-002",
    } as const;

    describe("when the provider has no row and another serves embeddings", () => {
      it("names the setting and the providers that can serve it", async () => {
        await expect(service({ azure }).prepare(embeddings)).rejects.toMatchObject({
          code: "evaluator_config_error",
          meta: {
            setting: "settings.embeddings_model",
            provider: "openai",
            status: "not configured",
            availableEmbeddingsProviders: ["azure"],
          },
        });
      });
    });

    describe("when the provider is disabled and another serves embeddings", () => {
      it("names the setting and the providers that can serve it", async () => {
        await expect(
          service({ azure, openai: provider({ enabled: false }) }).prepare(embeddings),
        ).rejects.toMatchObject({
          code: "evaluator_config_error",
          meta: {
            setting: "settings.embeddings_model",
            provider: "openai",
            status: "not enabled",
            availableEmbeddingsProviders: ["azure"],
          },
        });
      });
    });

    describe("when no enabled provider serves embeddings", () => {
      it("reports that none are available", async () => {
        await expect(
          service({
            azure: provider({ id: "mp_azure", provider: "azure", embeddingsModels: [] }),
            openai: provider({ enabled: false }),
          }).prepare(embeddings),
        ).rejects.toMatchObject({
          code: "evaluator_config_error",
          meta: { status: "not enabled", availableEmbeddingsProviders: [] },
        });
      });
    });
  });

  describe("given Azure deployment mappings", () => {
    // A service whose provider row and prepared execution params are supplied
    // per-test, so an Azure `deployment` param can be exercised. The deployment
    // is a routing fact, not a litellm call param: it must leave the X_LITELLM
    // block and land on the env name Langevals reads (#7766).
    function azureService(azureProvider: ModelProviderExecution, params: Record<string, string>) {
      const envService = ModelProviderEvaluatorModelEnvService.create({
        modelProviders: createApiFixture<ModelProviderApi>({
          getExecutionProviders: async () => ({ [azureProvider.provider]: azureProvider }),
          findRowServingModel: async () => null,
          prepareLangevalsExecution: async () => ({ parameters: params, headers: {} }),
        }),
        environment: {},
      });
      // These cases only read the env block, not the proxy headers.
      return {
        prepare: async (input: Parameters<typeof envService.prepare>[0]) =>
          (await envService.prepare(input)).env,
      };
    }

    describe("when a completion model resolves a deployment", () => {
      it("maps it to the env name Langevals consumes", async () => {
        const env = await azureService(
          provider({ provider: "azure", name: "Azure", models: ["gpt-5-mini"] }),
          { model: "azure/gpt-5-mini", api_key: "az-key", deployment: "prod-judge" },
        ).prepare({ ...base, model: "azure/gpt-5-mini" });

        expect(env).toMatchObject({ AZURE_DEPLOYMENT_NAME: "prod-judge" });
        expect(env).not.toHaveProperty("X_LITELLM_deployment");
      });
    });

    describe("when an embeddings model resolves a deployment", () => {
      it("maps it and preserves Azure credentials", async () => {
        const env = await azureService(
          provider({
            provider: "azure",
            name: "Azure",
            embeddingsModels: ["text-embedding-3-small"],
          }),
          {
            model: "azure/text-embedding-3-small",
            api_key: "az-key",
            deployment: "prod-embeddings",
          },
        ).prepare({ ...base, embeddings: true, model: "azure/text-embedding-3-small" });

        expect(env).toMatchObject({
          AZURE_EMBEDDINGS_DEPLOYMENT_NAME: "prod-embeddings",
          X_LITELLM_EMBEDDINGS_api_key: "az-key",
        });
        expect(env).not.toHaveProperty("X_LITELLM_EMBEDDINGS_deployment");
      });
    });

    describe("when the provider is not Azure", () => {
      it("does not turn deployment metadata into Azure routing", async () => {
        const env = await azureService(provider({ models: ["gpt-5-mini"] }), {
          model: "openai/gpt-5-mini",
          api_key: "sk-test",
          deployment: "whatever",
        }).prepare({ ...base, model: "openai/gpt-5-mini" });

        expect(env).not.toHaveProperty("AZURE_DEPLOYMENT_NAME");
        expect(env).not.toHaveProperty("AZURE_EMBEDDINGS_DEPLOYMENT_NAME");
        // litellm has no `deployment` call param, so it is dropped for every provider.
        expect(env).not.toHaveProperty("X_LITELLM_deployment");
      });
    });

    describe("when no mapping exists", () => {
      it("does not synthesize a deployment variable", async () => {
        const env = await azureService(
          provider({ provider: "azure", name: "Azure", models: ["gpt-5-mini"] }),
          { model: "azure/gpt-5-mini", api_key: "az-key" },
        ).prepare({ ...base, model: "azure/gpt-5-mini" });

        expect(env).not.toHaveProperty("AZURE_DEPLOYMENT_NAME");
      });
    });
  });

  describe("given an embeddings model on an evaluator with generation settings", () => {
    /** @scenario "An embeddings model is sent no generation parameters" */
    it("sends the judge's settings to the judge only", async () => {
      const settings = { max_tokens: 2048, temperature: 0.7, top_p: 1 };
      const bedrock = provider({
        provider: "bedrock",
        models: ["anthropic.claude-haiku"],
        embeddingsModels: ["amazon.titan-embed-text-v2:0"],
      });

      const embeddings = await service({ bedrock }).prepare({
        ...base,
        embeddings: true,
        model: "bedrock/amazon.titan-embed-text-v2:0",
        settings,
      });
      const judge = await service({ bedrock }).prepare({
        ...base,
        model: "bedrock/anthropic.claude-haiku",
        settings,
      });

      expect(
        Object.keys(embeddings.env).filter((key) => /max_tokens|temperature|top_p/.test(key)),
      ).toEqual([]);
      expect(judge.env).toMatchObject({
        X_LITELLM_max_tokens: "2048",
        X_LITELLM_temperature: "0.7",
      });
    });
  });

  describe("given a model call that goes through nlpgo's proxy", () => {
    it("prefixes the proxied parameters and hands back the headers langevals needs", async () => {
      const headers = { "X-LangWatch-Engine-Proxy": "http://nlp/go/proxy/v1" };
      const result = await service({ openai: provider({}) }, undefined, {
        parameters: { model: "openai/openai/gpt-5-mini", api_base: "http://nlp/go/proxy/v1" },
        headers,
      }).prepare({ ...base, model: "openai/gpt-5-mini" });

      expect(result).toEqual({
        env: {
          X_LITELLM_model: "openai/openai/gpt-5-mini",
          X_LITELLM_api_base: "http://nlp/go/proxy/v1",
        },
        headers,
      });
    });
  });
});
