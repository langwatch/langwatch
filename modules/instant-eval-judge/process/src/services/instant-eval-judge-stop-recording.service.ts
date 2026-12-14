/**
 * One classify whose routed stop after paid legs is recorded: what the legs spent goes under a
 * freshly minted request id, never the retry key, so the redelivery keeps the key's row. A spend
 * that cannot be written is logged with what it spent, and the stop is still what the caller gets.
 */

import {
  InstantEvalJudgeStoppedError,
  type InstantEvalClassification,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

type PaidLegs = {
  organizationId: string;
  projectId: string;
  inputTokens: number;
  costNanoUsd: number;
};

export class InstantEvalJudgeStopRecordingService {
  private constructor(
    private readonly deps: {
      classify: (call: InstantEvalClassification) => Promise<InstantEvalJudgement>;
      /** Prices and records one paid call, answering the price it charged. */
      record: (paid: PaidLegs) => Promise<number>;
      logger: Pick<Logger, "error">;
    },
  ) {}

  static create(deps: {
    classify: (call: InstantEvalClassification) => Promise<InstantEvalJudgement>;
    record: (paid: PaidLegs) => Promise<number>;
    logger: Pick<Logger, "error">;
  }): InstantEvalJudgeStopRecordingService {
    return new InstantEvalJudgeStopRecordingService(deps);
  }

  async classify({
    spend,
    call,
  }: {
    spend: Readonly<{ organizationId: string; projectId: string }>;
    call: InstantEvalClassification;
  }): Promise<InstantEvalJudgement> {
    const { classify, record, logger } = this.deps;
    try {
      return await classify(call);
    } catch (error) {
      if (!(error instanceof InstantEvalJudgeStoppedError)) throw error;
      const { organizationId, projectId } = spend;
      const { inputTokens, costNanoUsd } = error;
      let priceUsd: number;
      try {
        priceUsd = await record({ organizationId, projectId, inputTokens, costNanoUsd });
      } catch (recordError) {
        logger.error(
          { error: recordError, organizationId, projectId, inputTokens, costNanoUsd },
          "Instant Evals judge could not record a stopped call's paid legs; rethrowing the stop",
        );
        throw error;
      }
      throw new InstantEvalJudgeStoppedError({
        inputTokens,
        costNanoUsd,
        priceUsd,
        cause: error.cause,
      });
    }
  }
}
