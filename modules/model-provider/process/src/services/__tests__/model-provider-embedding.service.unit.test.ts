/**
 * Embeddings for topic clustering: calls of 100 texts, 4 in flight, priced at the input rate,
 * each answered call on the spend ledger, and the first failed call stopping the rest.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import {
  EmbeddingsSpentError,
  findMatchingModelCost,
  getStaticModelCostRates,
} from "@langwatch/model-provider-contract";
import { MockEmbeddingModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";

import { AiCallFailureService } from "../ai-call-failure.service.ts";
import { ModelProviderEmbeddingService } from "../model-provider-embedding.service.ts";
import type { MeteredCall } from "../model-provider-usage-metering.service.ts";

const MODEL = "openai/text-embedding-3-small";
const FEATURE = "analytics.topic_clustering_embeddings";

function harness({
  listCosts = async () => [],
  failOnCall,
  reportsUsage = true,
  isNlpServiceMissing = false,
}: {
  listCosts?: () => Promise<never[]>;
  failOnCall?: number;
  reportsUsage?: boolean;
  isNlpServiceMissing?: boolean;
} = {}) {
  let inFlight = 0;
  let mostInFlight = 0;
  let calls = 0;
  const metered: { call: MeteredCall; tokens: number }[] = [];
  const handle = new MockEmbeddingModelV3({
    maxEmbeddingsPerCall: 100,
    doEmbed: async ({ values }) => {
      calls += 1;
      const failing = calls === failOnCall;
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (failing) throw new Error("provider unavailable");
      return {
        embeddings: values.map((value) => [value.length, 1]),
        usage: { tokens: reportsUsage ? values.length * 3 : Number.NaN },
        warnings: [],
      };
    },
  });
  const service = ModelProviderEmbeddingService.create({
    execution: {
      resolveEmbedding: async () => ({
        handle,
        model: MODEL,
        modelProviderId: "provider_1",
        projectRates: [],
      }),
    },
    aiCallFailures: AiCallFailureService.create(),
    costRules: { listCosts },
    isNlpServiceMissing,
    metering: {
      recordEmbeddings: async ({ call, tokens }) => {
        metered.push({ call, tokens });
      },
    },
  });
  return { service, handle, metered, mostInFlight: () => mostInFlight, calls: () => calls };
}

const textsOf = (count: number) => Array.from({ length: count }, (_, i) => "x".repeat(i + 1));

describe("ModelProviderEmbeddingService", () => {
  /** @scenario "The cost is the naming calls plus the embeddings at the model's input rate" */
  it("embeds in calls of 100 texts, 4 at a time, in order, at the model's input rate", async () => {
    const { service, handle, mostInFlight } = harness();
    const texts = textsOf(950);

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

  it("writes each answered call's tokens to the spend ledger under the provider row", async () => {
    const { service, metered } = harness();

    await service.embed({ projectId: "project_1", featureKey: FEATURE, texts: textsOf(250) });

    expect(metered.map(({ tokens }) => tokens).toSorted((a, b) => a - b)).toEqual([150, 300, 300]);
    expect(metered[0]!.call).toEqual({
      projectId: "project_1",
      model: MODEL,
      modelProviderId: "provider_1",
      featureKey: FEATURE,
    });
  });

  it("stops sending the remaining calls once one fails, and rethrows that failure", async () => {
    const { service, calls } = harness({ failOnCall: 1 });

    const failure = await service
      .embed({ projectId: "project_1", featureKey: FEATURE, texts: textsOf(2_000) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    const reason = failure instanceof EmbeddingsSpentError ? failure.cause : failure;
    expect(reason).toMatchObject({ code: "ai_call_failed" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls()).toBeLessThanOrEqual(4);
  });

  /** @scenario "An embeddings call that fails partway returns what its answered calls cost" */
  it("carries the priced spend of the calls that answered before a later call failed", async () => {
    const { service, metered } = harness({ failOnCall: 5 });

    const failure = await service
      .embed({ projectId: "project_1", featureKey: FEATURE, texts: textsOf(1_000) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(EmbeddingsSpentError);
    if (!(failure instanceof EmbeddingsSpentError)) throw new Error("expected spent error");
    expect(failure.cause).toMatchObject({ code: "ai_call_failed" });
    const tokens = metered.reduce((sum, entry) => sum + entry.tokens, 0);
    expect(tokens).toBeGreaterThanOrEqual(4 * 300);
    const [rate] = findMatchingModelCost(MODEL, getStaticModelCostRates());
    expect(failure.costUsd).toBeCloseTo(tokens * (rate?.inputCostPerToken ?? 0), 12);
  });

  /** @scenario "A topics evaluation on a server without the NLP service fails with the reason" */
  it("names the missing NLP service and sends no text", async () => {
    const { service, calls } = harness({ isNlpServiceMissing: true });

    await expect(
      service.embed({ projectId: "project_1", featureKey: FEATURE, texts: textsOf(12) }),
    ).rejects.toMatchObject({
      code: "evaluator_config_error",
      message: expect.stringContaining("The NLP service is needed for topic clustering"),
      meta: { reason: "nlp_service_not_configured", featureKey: FEATURE },
    });
    expect(calls()).toBe(0);
  });

  /** @scenario "Embeddings a provider reports no usage for are counted from their text" */
  it("counts about four bytes a token when the provider reports no usage", async () => {
    const { service, metered } = harness({ reportsUsage: false });

    const answer = await service.embed({
      projectId: "project_1",
      featureKey: FEATURE,
      texts: ["x".repeat(400), "é".repeat(100)],
    });

    expect(answer.tokens).toBe(150);
    expect(answer.costUsd).toBeGreaterThan(0);
    expect(metered.map(({ tokens }) => tokens)).toEqual([150]);
  });

  it("leaves the embeddings unpriced when the project's cost rules cannot be read", async () => {
    const { service } = harness({
      listCosts: async () => {
        throw new Error("database unavailable");
      },
    });

    const answer = await service.embed({
      projectId: "project_1",
      featureKey: FEATURE,
      texts: ["a"],
    });

    expect(answer.costUsd).toBeNull();
  });
});

describe("given the project's own cost rule for the embeddings model (10986)", () => {
  const ownRule = {
    id: "cost_embed",
    organizationId: "organization_1",
    scopeType: "PROJECT" as const,
    scopeId: "project_1",
    model: MODEL,
    regex: "text-embedding-3-small$",
    inputCostPerToken: 1e-6,
    outputCostPerToken: 0,
    cacheReadCostPerToken: null,
    cacheCreationCostPerToken: null,
    cacheCreation1hCostPerToken: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };

  /** @scenario A platform call priced by the project's own cost rule carries that price to the ledger */
  it("reads the rules once, hands them to each metered call and prices the run by them", async () => {
    const metered: MeteredCall[] = [];
    let reads = 0;
    const handle = new MockEmbeddingModelV3({
      maxEmbeddingsPerCall: 100,
      doEmbed: async ({ values }) => ({
        embeddings: values.map(() => [1]),
        usage: { tokens: values.length * 3 },
        warnings: [],
      }),
    });
    const service = ModelProviderEmbeddingService.create({
      execution: {
        resolveEmbedding: async (input) => ({
          handle,
          model: MODEL,
          modelProviderId: "provider_1",
          projectRates: input.projectRates ?? [],
        }),
      },
      aiCallFailures: AiCallFailureService.create(),
      costRules: {
        listCosts: async () => {
          reads += 1;
          return [ownRule];
        },
      },
      metering: { recordEmbeddings: async ({ call }) => void metered.push(call) },
    });

    const answer = await service.embed({
      projectId: "project_1",
      featureKey: FEATURE,
      texts: textsOf(150),
    });

    expect(reads).toBe(1);
    expect(metered).toHaveLength(2);
    expect(metered.every((call) => call.projectRates?.[0]?.regex === ownRule.regex)).toBe(true);
    expect(answer.costUsd).toBeCloseTo(150 * 3 * 1e-6, 12);
  });
});
