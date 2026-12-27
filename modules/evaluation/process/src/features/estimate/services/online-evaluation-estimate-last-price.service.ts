import {
  onlineEvaluationEstimateInputSchema,
  type OnlineEvaluationEstimate,
  type OnlineEvaluationEstimateInput,
  type OnlineEvaluationEstimateReader,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import {
  ESTIMATE_COUNT_TTL_SECONDS,
  estimateAskersOf,
  estimateCacheKey,
} from "../rules/online-evaluation-estimate.rules.ts";
import type { OnlineEvaluationEstimateCacheService } from "./online-evaluation-estimate-cache.service.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

const lastPriceSchema = z.object({ costPerDayUsd: z.number().min(0), isAtLeast: z.boolean() });
type LastPrice = z.infer<typeof lastPriceSchema>;

/**
 * The cost a day each asker was last quoted for one exact draft, kept 5 minutes for a caller that
 * must not wait for a count. An estimate never reads it (ADR-243).
 */
export class OnlineEvaluationEstimateLastPriceService {
  static create(
    deps: Readonly<{ cache: OnlineEvaluationEstimateCacheService }>,
  ): OnlineEvaluationEstimateLastPriceService {
    return new OnlineEvaluationEstimateLastPriceService(deps.cache);
  }

  private constructor(private readonly cache: OnlineEvaluationEstimateCacheService) {}

  /**
   * Keeps what the estimate quoted; an unpriced draft and a key of no person or id keep none. One
   * that cannot be kept is only logged: the estimate it came from still answers.
   */
  async remember({
    input,
    by,
    estimate,
  }: {
    input: OnlineEvaluationEstimateInput;
    by: OnlineEvaluationEstimateReader;
    estimate: OnlineEvaluationEstimate;
  }): Promise<void> {
    const [askerId] = estimateAskersOf(by);
    if (askerId === undefined || !estimate.valid || estimate.costPerDayUsd === null) return;
    const { costPerDayUsd, calls } = estimate;
    const value: LastPrice = { costPerDayUsd, isAtLeast: calls.isAtLeast };
    try {
      await this.cache.save({
        key: lastPriceKey({ input, askerId }),
        value,
        ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS,
      });
    } catch (error) {
      logger.warn({ projectId: input.projectId, error }, "Could not keep the price of an estimate");
    }
  }

  /** The price kept for this draft and asker, or none. */
  async find({
    input,
    askerId,
  }: {
    input: OnlineEvaluationEstimateInput;
    askerId: string;
  }): Promise<LastPrice[]> {
    const kept = lastPriceSchema.safeParse(await this.cache.find(lastPriceKey({ input, askerId })));
    return kept.success ? [kept.data] : [];
  }
}

/** Every part of the draft that moves its price, parsed so its fields always print in one order. */
function lastPriceKey({
  input,
  askerId,
}: {
  input: OnlineEvaluationEstimateInput;
  askerId: string;
}): string {
  const { projectId, level, query, preconditions, sample, engine } =
    onlineEvaluationEstimateInputSchema.parse(input);
  const kept = preconditions?.length ? preconditions : null;
  return estimateCacheKey(["price", projectId, askerId, level, query, kept, sample ?? 1, engine]);
}
