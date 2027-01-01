/**
 * Embeds texts with a feature's configured embeddings model, through nlpgo's embeddings proxy, in
 * calls of 100 texts with 4 in flight, priced at the model's input rate. ADR-262.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import {
  EmbeddingsSpentError,
  EvaluatorConfigError,
  findFeatureByKey,
  getStaticModelCostRates,
  modelCostRatesOf,
  type ModelCost,
  type ModelCostRate,
  type ModelProviderEmbeddingInput,
  type ModelProviderEmbeddingResult,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { embedMany, type EmbeddingModel } from "ai";

import { judgeCostOf } from "../rules/judge-structured.rules.ts";
import type { AiCallFailureService } from "./ai-call-failure.service.ts";
import type {
  MeteredCall,
  ModelProviderUsageMeteringService,
} from "./model-provider-usage-metering.service.ts";

const logger = createLogger("langwatch:model-provider:embedding");

/** Texts per provider call, and calls in flight at once. */
export const EMBEDDING_BATCH_SIZE = 100;
export const EMBEDDING_CALLS_IN_FLIGHT = 4;

type EmbeddingDependencies = Readonly<{
  execution: {
    resolveEmbedding(input: {
      projectId: string;
      featureKey: string;
      projectRates?: readonly ModelCostRate[];
    }): Promise<{
      handle: EmbeddingModel;
      model: string;
      modelProviderId: string;
      /** The rules that may price the call: none on a provider LangWatch supplies. */
      projectRates: readonly ModelCostRate[];
    }>;
  };
  aiCallFailures: AiCallFailureService;
  costRules: { listCosts(input: { projectId: string }): Promise<ModelCost[]> };
  /** True on a server without the NLP service, whose proxy carries every embeddings call. */
  isNlpServiceMissing?: boolean;
  /** Writes each answered call's tokens to the spend ledger (ADR-193). */
  metering?: Pick<ModelProviderUsageMeteringService, "recordEmbeddings">;
}>;

type EmbeddedBatch = { embeddings: number[][]; tokens: number };

/** What the answered batches of one call have metered so far, and the rules that price them. */
type Spent = { model: string; tokens: number; projectRates: readonly ModelCostRate[] };

/** Gemini reports no usage for embeddings: about four bytes of text per token stand in for it. */
function embeddedTokensOf({ reported, texts }: { reported: number; texts: string[] }): number {
  if (Number.isFinite(reported)) return reported;
  return Math.ceil(texts.reduce((bytes, text) => bytes + Buffer.byteLength(text), 0) / 4);
}

/** What texts fail with where no NLP service is there to embed them. */
function nlpServiceMissing({ featureKey }: { featureKey: string }): EvaluatorConfigError {
  return new EvaluatorConfigError(
    "The NLP service is needed for topic clustering, and this LangWatch server runs without it. " +
      "Ask whoever runs the server to add the NLP service.",
    { meta: { reason: "nlp_service_not_configured", featureKey } },
  );
}

export class ModelProviderEmbeddingService {
  static create(deps: EmbeddingDependencies): ModelProviderEmbeddingService {
    return new ModelProviderEmbeddingService(deps);
  }

  private constructor(private readonly deps: EmbeddingDependencies) {}

  async embed(input: ModelProviderEmbeddingInput): Promise<ModelProviderEmbeddingResult> {
    const feature = findFeatureByKey(input.featureKey)[0];
    // A missing registry entry is a build-time mistake, not a customer-actionable cause.
    if (!feature) throw new Error(`${input.featureKey} feature is not registered`);
    if (this.deps.isNlpServiceMissing) throw nlpServiceMissing({ featureKey: input.featureKey });
    const spent: Spent = { model: "", tokens: 0, projectRates: [] };
    // One lookup prices the run and its spend rows alike (10986); unreadable rules price neither.
    const rules = await this.readRules(input.projectId);
    const answered = await this.deps.aiCallFailures
      .wrapAiCall(feature, async () => {
        const resolved = await this.deps.execution.resolveEmbedding({
          projectId: input.projectId,
          featureKey: input.featureKey,
          ...(rules?.length ? { projectRates: rules } : {}),
        });
        const { handle, model, modelProviderId, projectRates } = resolved;
        const call = {
          projectId: input.projectId,
          model,
          modelProviderId,
          featureKey: input.featureKey,
          onlineEvaluation: input.onlineEvaluation,
          ...(projectRates.length > 0 ? { projectRates } : {}),
        };
        spent.model = model;
        spent.projectRates = projectRates;
        const results = await this.embedBatches({ input, handle, call, spent });
        return {
          model,
          embeddings: results.flatMap((result) => result.embeddings),
          tokens: results.reduce((sum, result) => sum + result.tokens, 0),
        };
      })
      .catch((error: unknown) => this.rethrowWithSpend({ rules, spent, error }));
    return { ...answered, costUsd: this.priceOf({ rules, spent: { ...spent, ...answered } }) };
  }

  /** Rethrows a failure, carrying the priced spend of the batches that answered before it. */
  private rethrowWithSpend({
    rules,
    spent,
    error,
  }: {
    rules: readonly ModelCostRate[] | null;
    spent: Spent;
    error: unknown;
  }): never {
    if (spent.tokens === 0) throw error;
    const costUsd = this.priceOf({ rules, spent });
    if (!costUsd) throw error;
    throw new EmbeddingsSpentError({ costUsd, cause: error });
  }

  /** The batches in order, 4 in flight; the first failure stops the rest and is rethrown. */
  private async embedBatches({
    input,
    handle,
    call,
    spent,
  }: {
    input: ModelProviderEmbeddingInput;
    handle: EmbeddingModel;
    call: MeteredCall;
    spent: Spent;
  }): Promise<EmbeddedBatch[]> {
    const batches = Array.from(
      { length: Math.ceil(input.texts.length / EMBEDDING_BATCH_SIZE) },
      (_, index) =>
        input.texts.slice(index * EMBEDDING_BATCH_SIZE, (index + 1) * EMBEDDING_BATCH_SIZE),
    );
    const stop = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([input.signal as AbortSignal, stop.signal])
      : stop.signal;
    const results: EmbeddedBatch[] = Array.from({ length: batches.length });
    let next = 0;
    const worker = async () => {
      while (next < batches.length && !signal.aborted) {
        const index = next++;
        const startedAt = performance.now();
        const answer = await embedMany({
          model: handle,
          values: batches[index]!,
          abortSignal: signal,
        });
        const tokens = embeddedTokensOf({ reported: answer.usage.tokens, texts: batches[index]! });
        await this.deps.metering?.recordEmbeddings({ call, tokens, startedAt });
        spent.tokens += tokens;
        results[index] = { embeddings: answer.embeddings, tokens };
      }
    };
    const workers = Array.from(
      { length: Math.min(EMBEDDING_CALLS_IN_FLIGHT, batches.length) },
      () =>
        worker().catch((error: unknown) => {
          stop.abort(error);
          throw error;
        }),
    );
    const settled = await Promise.allSettled(workers);
    const failed = settled.find((one) => one.status === "rejected");
    if (failed) throw failed.reason;
    if (signal.aborted) throw signal.reason;
    return results;
  }

  /** The embedded tokens at the model's input rate; unpriced, or unreadable rules, is null. */
  private priceOf({
    rules,
    spent,
  }: {
    rules: readonly ModelCostRate[] | null;
    spent: Spent;
  }): number | null {
    if (rules === null) return null;
    const cost = judgeCostOf({
      model: spent.model,
      usage: {
        inputTokens: spent.tokens,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      projectRates: spent.projectRates,
      catalogueRates: getStaticModelCostRates(),
    });
    return cost.priced ? cost.usd : null;
  }

  /** The project's cost rules, or null when they cannot be read. */
  private async readRules(projectId: string): Promise<ModelCostRate[] | null> {
    try {
      return modelCostRatesOf(await this.deps.costRules.listCosts({ projectId }));
    } catch (error) {
      logger.warn({ projectId, error }, "custom model costs unreadable; embeddings unpriced");
      return null;
    }
  }
}
