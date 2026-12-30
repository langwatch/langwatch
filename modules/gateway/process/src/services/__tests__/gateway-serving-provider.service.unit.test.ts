/**
 * @vitest-environment node
 * Which provider row a budget limited to one provider is checked for. ADR-275.
 * @see modules/gateway/specs/online-evaluation-budget-check.feature
 */
import type {
  ModelProvider,
  ModelProviderApi,
  ModelProviderExecution,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { GatewayServingProviderService } from "../gateway-serving-provider.service.ts";

const AT = new Date("2026-12-01T00:00:00Z");

const row: ModelProvider = {
  id: "mp_custom",
  organizationId: "organization-1",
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
  createdAt: AT,
  updatedAt: AT,
};

const selectedRow = (models: string[]): ModelProviderExecution => ({
  ...row,
  id: "mp_project",
  models,
  embeddingsModels: null,
  isSystem: false,
  embeddingsUnsupported: false,
});

function serving({ models, failure }: { models: string[]; failure?: Error }) {
  return GatewayServingProviderService.create({
    providerRows: createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => {
        if (failure) throw failure;
        return { openai: selectedRow(models) };
      },
      findRowServingModel: async () => row,
    }),
  });
}

const call = { projectId: "project-1", model: "openai/gpt-5-mini" };

describe("the provider row a model call runs on", () => {
  /** @scenario The provider a budget is checked for is the one the judge call runs on */
  it("is the project's own row when that row lists the model", async () => {
    await expect(serving({ models: ["gpt-5-mini"] }).servingProviderId(call)).resolves.toBe(
      "mp_project",
    );
  });

  it("is another row serving the model when the project's own does not list it", async () => {
    await expect(serving({ models: [] }).servingProviderId(call)).resolves.toBe("mp_custom");
  });

  it("is the row a model names by its id", async () => {
    await expect(
      serving({ models: [] }).servingProviderId({ ...call, model: "mp_named/gpt-5-mini" }),
    ).resolves.toBe("mp_named");
  });

  it("fails for a check, and is unknown for a spend already made, when the rows are down", async () => {
    const down = serving({ models: [], failure: new Error("the rows are down") });

    await expect(down.servingProviderId(call)).rejects.toThrow("the rows are down");
    await expect(down.servingProviderIdOfSpend(call)).resolves.toBe("");
  });
});
