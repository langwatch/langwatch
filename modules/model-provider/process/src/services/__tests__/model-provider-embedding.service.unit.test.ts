/**
 * Embeddings for topic clustering: calls of 100 texts, 4 in flight, priced at the input rate.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import { findMatchingModelCost, getStaticModelCostRates } from "@langwatch/model-provider-contract";
import { MockEmbeddingModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";

import { AiCallFailureService } from "../ai-call-failure.service.ts";
import { ModelProviderEmbeddingService } from "../model-provider-embedding.service.ts";

const MODEL = "openai/text-embedding-3-small";
const FEATURE = "analytics.topic_clustering_embeddings";

function harness(listCosts: () => Promise<never[]> = async () => []) {
  let inFlight = 0;
  let mostInFlight = 0;
  const handle = new MockEmbeddingModelV3({
    maxEmbeddingsPerCall: 100,
    doEmbed: async ({ values }) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return {
        embeddings: values.map((value) => [value.length, 1]),
        usage: { tokens: values.length * 3 },
        warnings: [],
      };
    },
  });
  const service = ModelProviderEmbeddingService.create({
    execution: { resolveEmbedding: async () => ({ handle, model: MODEL }) },
    aiCallFailures: AiCallFailureService.create(),
    costRules: { listCosts },
  });
  return { service, handle, mostInFlight: () => mostInFlight };
}

describe("ModelProviderEmbeddingService", () => {
  /** @scenario "The cost is the naming calls plus the embeddings at the model's input rate" */
  it("embeds in calls of 100 texts, 4 at a time, in order, at the model's input rate", async () => {
    const { service, handle, mostInFlight } = harness();
    const texts = Array.from({ length: 950 }, (_, index) => "x".repeat(index + 1));

    const answer = await service.embed({ projectId: "project_1", featureKey: FEATURE, texts });

    expect(handle.doEmbedCalls).toHaveLength(10);
    expect(handle.doEmbedCalls.every((call) => call.values.length <= 100)).toBe(true);
    expect(mostInFlight()).toBe(4);
    expect(answer.embeddings.map(([length]) => length)).toEqual(texts.map((text) => text.length));
    expect(answer.tokens).toBe(950 * 3);
    const [rate] = findMatchingModelCost(MODEL, getStaticModelCostRates());
    expect(rate?.inputCostPerToken).toBeGreaterThan(0);
    expect(answer.costUsd).toBeCloseTo(950 * 3 * (rate?.inputCostPerToken ?? 0), 12);
  });

  it("leaves the embeddings unpriced when the project's cost rules cannot be read", async () => {
    const { service } = harness(async () => {
      throw new Error("database unavailable");
    });

    const answer = await service.embed({
      projectId: "project_1",
      featureKey: FEATURE,
      texts: ["a"],
    });

    expect(answer.costUsd).toBeNull();
  });
});
