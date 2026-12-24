/**
 * Appends a judge call's priced fact under its one request id. The outbox keeps one the queue does
 * not take (ADR-250 decision 10); the call fails only when nothing can have landed (ADR-174).
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { PROVIDER_USAGE_HAND_OFF_TIMEOUT_MS } from "@langwatch/gateway-contract";
import { isQueueStagingClosed, isTenantBacklogFull } from "@langwatch/group-queue";
import {
  InstantEvalJudgeSpendNotRecordedError,
  type InstantEvalJudgeSpendPricedEventData,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

/** A priced fact is appended up to three times, with these waits between, as PII spend is. */
export const INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS = [100, 200] as const;

/**
 * How long one append may take before it is abandoned. A call waits at most 3 × this + 300 ms on
 * the queue, then up to the hand-off's 5 s on the outbox when the queue took nothing.
 */
export const INSTANT_EVAL_SPEND_APPEND_DEADLINE_MS = 500;

/** Where a priced fact waits when the queue did not take it: one row per request id. */
export interface InstantEvalJudgeSpendOutbox {
  keep(input: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void>;
}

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

async function withinDeadline({ write, ms }: { write: Promise<void>; ms: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SpendAppendDeadlineError(`no answer within ${ms} ms`)), ms);
  });
  try {
    await Promise.race([write, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

type InstantEvalJudgeSpendAppendDeps = Readonly<{
  recordSpendPriced: (fact: InstantEvalJudgeSpendPricedEventData) => Promise<void>;
  /** Keeps a fact the queue did not take, for the worker to append later. */
  outbox: InstantEvalJudgeSpendOutbox;
  logger: Pick<Logger, "warn" | "error">;
  sleep?: (ms: number) => Promise<void>;
}>;

/** What the outbox answered: kept, no answer in time so it may still be, or refused. */
type KeepOutcome = { kept: true } | { kept: false; mayLand: boolean; reason: Error };

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

function loggedFieldsOf({
  organizationId,
  projectId,
  requestId,
  priceNanoUsd,
}: InstantEvalJudgeSpendPricedEventData) {
  return { organizationId, projectId, requestId, priceNanoUsd };
}

/**
 * The whole fact and both stores' errors, so it can be recorded by hand. The outbox's error goes
 * by name and message: the logger serialises an Error only under its registered keys.
 */
function lostFactFieldsOf({
  fact,
  error,
  outboxError,
}: {
  fact: InstantEvalJudgeSpendPricedEventData;
  error: unknown;
  outboxError: Error;
}) {
  return {
    ...loggedFieldsOf(fact),
    error,
    outboxError: { name: outboxError.name, message: outboxError.message },
    fact,
  };
}

export class InstantEvalJudgeSpendAppendService {
  static create(deps: InstantEvalJudgeSpendAppendDeps): InstantEvalJudgeSpendAppendService {
    return new InstantEvalJudgeSpendAppendService(deps);
  }

  private constructor(private readonly deps: InstantEvalJudgeSpendAppendDeps) {}

  /**
   * Resolves once the fact is appended or kept in the outbox, or may still be; throws when no
   * attempt was sent and the outbox refused it too.
   */
  async append({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    const sleep = this.deps.sleep ?? sleepFor;
    const reasons: Error[] = [];
    for (const waitMs of [...INSTANT_EVAL_SPEND_APPEND_RETRY_WAITS_MS, undefined]) {
      try {
        return await this.recordKept({ fact });
      } catch (error) {
        reasons.push(asError(error));
        if (waitMs !== undefined) await sleep(waitMs);
      }
    }
    const outcome = await this.#keep({ fact, error: reasons.at(-1) });
    if (outcome.kept) return;
    const fields = lostFactFieldsOf({ fact, error: reasons.at(-1), outboxError: outcome.reason });
    if (outcome.mayLand || !reasons.every(neverSent)) {
      this.deps.logger.error(
        fields,
        "Instant Evals judge spend not confirmed; it may still land, so the verdict stands",
      );
      return;
    }
    this.deps.logger.error(
      fields,
      "Instant Evals judge spend could not be recorded; the call fails",
    );
    throw new InstantEvalJudgeSpendNotRecordedError({ reasons: [...reasons, outcome.reason] });
  }

  /**
   * One append, then the outbox. When neither took the fact it is logged whole and the append's
   * own error thrown: a run's finish is redelivered under the same request id, a judged query's
   * is not, so the log is that one's last copy.
   */
  async appendOnce({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    try {
      await this.recordKept({ fact });
    } catch (error) {
      const outcome = await this.#keep({ fact, error });
      if (outcome.kept) return;
      this.deps.logger.error(
        lostFactFieldsOf({ fact, error, outboxError: outcome.reason }),
        "Instant Evals judge spend neither appended nor kept in the outbox",
      );
      throw error;
    }
  }

  /** One append within its deadline; the outbox retries a kept fact whose append throws. */
  async recordKept({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    await withinDeadline({
      write: this.deps.recordSpendPriced(fact),
      ms: INSTANT_EVAL_SPEND_APPEND_DEADLINE_MS,
    });
  }

  async #keep({
    fact,
    error,
  }: {
    fact: InstantEvalJudgeSpendPricedEventData;
    error: unknown;
  }): Promise<KeepOutcome> {
    const { outbox, logger } = this.deps;
    try {
      await withinDeadline({
        write: outbox.keep({ fact }),
        ms: PROVIDER_USAGE_HAND_OFF_TIMEOUT_MS,
      });
      logger.warn(
        { ...loggedFieldsOf(fact), error },
        "Instant Evals judge spend kept in the outbox for the worker",
      );
      return { kept: true };
    } catch (outboxError) {
      return {
        kept: false,
        // A rejection can follow a committed row, so only a write that was never sent is a refusal.
        mayLand: !(outboxError instanceof InstantEvalJudgeSpendNotConnectedError),
        reason: asError(outboxError),
      };
    }
  }
}
