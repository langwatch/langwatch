/**
 * Appends a judge call's priced fact under its one request id, failing the call only when no
 * attempt can have landed (ADR-174 decision 8).
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { isQueueStagingClosed, isTenantBacklogFull } from "@langwatch/group-queue";
import {
  InstantEvalJudgeSpendNotRecordedError,
  type InstantEvalJudgeSpendPricedEventData,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

/** A priced fact is appended up to three times, with these waits between, as PII spend is. */
export const INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS = [100, 200] as const;

/** How long one append may take before it is abandoned: a call waits at most 3 × this + 300 ms. */
export const INSTANT_EVAL_SPEND_APPEND_DEADLINE_MS = 500;

/** The judge's spend pipeline is not registered yet, so nothing was sent. */
export class InstantEvalJudgeSpendNotConnectedError extends Error {
  override readonly name = "InstantEvalJudgeSpendNotConnectedError";
}

class SpendAppendDeadlineError extends Error {
  override readonly name = "SpendAppendDeadlineError";
}

/** A refusal raised before the command reached the queue: that attempt can never land. */
function neverSent(error: unknown): boolean {
  return (
    error instanceof InstantEvalJudgeSpendNotConnectedError ||
    isQueueStagingClosed(error) ||
    isTenantBacklogFull(error)
  );
}

async function withinDeadline(write: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new SpendAppendDeadlineError("no answer within the append deadline")),
      INSTANT_EVAL_SPEND_APPEND_DEADLINE_MS,
    );
  });
  try {
    await Promise.race([write, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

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

  /** Resolves once the fact is appended, or may still be; throws when no attempt was sent. */
  async append({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    const { recordSpendPriced, logger } = this.deps;
    const sleep = this.deps.sleep ?? sleepFor;
    const reasons: Error[] = [];
    for (const waitMs of [...INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS, undefined]) {
      try {
        return await withinDeadline(recordSpendPriced(fact));
      } catch (error) {
        reasons.push(error instanceof Error ? error : new Error(String(error)));
        if (waitMs !== undefined) await sleep(waitMs);
      }
    }
    const fields = {
      error: reasons.at(-1),
      organizationId: fact.organizationId,
      projectId: fact.projectId,
      requestId: fact.requestId,
      priceNanoUsd: fact.priceNanoUsd,
    };
    if (!reasons.every(neverSent)) {
      logger.error(
        fields,
        "Instant Evals judge spend not confirmed; it may still land, so the verdict stands",
      );
      return;
    }
    logger.error(fields, "Instant Evals judge spend could not be recorded; the call fails");
    throw new InstantEvalJudgeSpendNotRecordedError({ reasons });
  }
}
