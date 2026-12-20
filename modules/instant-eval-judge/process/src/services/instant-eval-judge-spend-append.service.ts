/**
 * Appends a judge call's priced fact, retried under its one request id, and fails the call when it
 * cannot (ADR-174 decision 8): a cost is never reported without its spend row.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import {
  InstantEvalJudgeSpendNotRecordedError,
  type InstantEvalJudgeSpendPricedEventData,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

/** A priced fact is appended up to three times, with these waits between, as PII spend is. */
export const INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS = [100, 200] as const;

type InstantEvalJudgeSpendAppendDeps = Readonly<{
  recordSpendPriced: (fact: InstantEvalJudgeSpendPricedEventData) => Promise<void>;
  logger: Pick<Logger, "error">;
  sleep?: (ms: number) => Promise<void>;
}>;

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class InstantEvalJudgeSpendAppendService {
  static create(deps: InstantEvalJudgeSpendAppendDeps): InstantEvalJudgeSpendAppendService {
    return new InstantEvalJudgeSpendAppendService(deps);
  }

  private constructor(private readonly deps: InstantEvalJudgeSpendAppendDeps) {}

  /** Resolves once the fact is appended; a repeat under the same request id is one row. */
  async append({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    const { recordSpendPriced, logger } = this.deps;
    const sleep = this.deps.sleep ?? sleepFor;
    const reasons: Error[] = [];
    for (const waitMs of [...INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS, undefined]) {
      try {
        return await recordSpendPriced(fact);
      } catch (error) {
        reasons.push(error instanceof Error ? error : new Error(String(error)));
        if (waitMs !== undefined) await sleep(waitMs);
      }
    }
    logger.error(
      {
        error: reasons.at(-1),
        organizationId: fact.organizationId,
        projectId: fact.projectId,
        requestId: fact.requestId,
        priceNanoUsd: fact.priceNanoUsd,
      },
      "Instant Evals judge spend could not be recorded; the call fails",
    );
    throw new InstantEvalJudgeSpendNotRecordedError({ reasons });
  }
}
