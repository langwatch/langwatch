/**
 * Embeds texts with a feature's configured embeddings model, through nlpgo's embeddings proxy, in
 * calls of 100 texts with 4 in flight, priced at the model's input rate. ADR-262.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import {
  findFeatureByKey,
  getStaticModelCostRates,
  modelCostRatesOf,
  type ModelCost,
  type ModelProviderEmbeddingInput,
  type ModelProviderEmbeddingResult,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { embedMany, type EmbeddingModel } from "ai";

import { judgeCostOf } from "../rules/judge-structured.rules.ts";
import type { AiCallFailureService } from "./ai-call-failure.service.ts";

const logger = createLogger("langwatch:model-provider:embedding");

/** Texts per provider call, and calls in flight at once. */
export const EMBEDDING_BATCH_SIZE = 100;
export const EMBEDDING_CALLS_IN_FLIGHT = 4;

type EmbeddingDependencies = Readonly<{
  execution: {
    resolveEmbedding(input: {
      projectId: string;
      featureKey: string;
    }): Promise<{ handle: EmbeddingModel; model: string }>;
  };
  aiCallFailures: AiCallFailureService;
  costRules: { listCosts(input: { projectId: string }): Promise<ModelCost[]> };
}>;

export class ModelProviderEmbeddingService {
  static create(deps: EmbeddingDependencies): ModelProviderEmbeddingService {
    return new ModelProviderEmbeddingService(deps);
  }

  private constructor(private readonly deps: EmbeddingDependencies) {}

  async embed(input: ModelProviderEmbeddingInput): Promise<ModelProviderEmbeddingResult> {
    const feature = findFeatureByKey(input.featureKey)[0];
    // A missing registry entry is a build-time mistake, not a customer-actionable cause.
    if (!feature) throw new Error(`${input.featureKey} feature is not registered`);
    const answered = await this.deps.aiCallFailures.wrapAiCall(feature, async () => {
      const { handle, model } = await this.deps.execution.resolveEmbedding({
        projectId: input.projectId,
        featureKey: input.featureKey,
      });
      const batches: string[][] = [];
      for (let start = 0; start < input.texts.length; start += EMBEDDING_BATCH_SIZE) {
        batches.push(input.texts.slice(start, start + EMBEDDING_BATCH_SIZE));
      }
      const results: { embeddings: number[][]; tokens: number }[] = Array.from({
        length: batches.length,
      });
      let next = 0;
      const worker = async () => {
        while (next < batches.length) {
          const index = next++;
          const answer = await embedMany({
            model: handle,
            values: batches[index]!,
            ...(input.signal ? { abortSignal: input.signal as AbortSignal } : {}),
          });
          results[index] = { embeddings: answer.embeddings, tokens: answer.usage.tokens ?? 0 };
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(EMBEDDING_CALLS_IN_FLIGHT, batches.length) }, worker),
      );
      return {
        model,
        embeddings: results.flatMap((result) => result.embeddings),
        tokens: results.reduce((sum, result) => sum + result.tokens, 0),
      };
    });
    return { ...answered, costUsd: await this.priceOf(input.projectId, answered) };
  }

  /** The embedded tokens at the model's input rate; unpriced, or unreadable rules, is null. */
  private async priceOf(
    projectId: string,
    answered: { model: string; tokens: number },
  ): Promise<number | null> {
    try {
      const cost = judgeCostOf({
        model: answered.model,
        usage: {
          inputTokens: answered.tokens,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        projectRates: modelCostRatesOf(await this.deps.costRules.listCosts({ projectId })),
        catalogueRates: getStaticModelCostRates(),
      });
      return cost.priced ? cost.usd : null;
    } catch (error) {
      logger.warn({ projectId, error }, "custom model costs unreadable; embeddings unpriced");
      return null;
    }
  }
}
