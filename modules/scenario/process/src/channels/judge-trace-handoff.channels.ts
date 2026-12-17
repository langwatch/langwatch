// Worker side of a run child's judge reading its own run's trace over IPC (ADR-229).
// The messages are the contract's; the pin and the read are the run session's.

import {
  isJudgeTracePinMessage,
  isJudgeTraceReadMessage,
  JUDGE_TRACE_MAX_READS_IN_FLIGHT,
  JUDGE_TRACE_MAX_READS_PER_WINDOW,
  JUDGE_TRACE_READ_WINDOW_MS,
  JUDGE_TRACE_PIN_ACK_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
  type JudgeTracePinAckMessage,
  type JudgeTraceReadResultMessage,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { nowInstant } from "@langwatch/time";

import type { ScenarioChildJudgeTraceRun } from "./scenario-child.channel.ts";

/** What one child message gets: a reply, or nothing when it is not a judge trace request. */
export type JudgeTraceReplyResult =
  | { kind: "reply"; reply: JudgeTracePinAckMessage | JudgeTraceReadResultMessage }
  | { kind: "ignored" };

/** How many reads one child may have: at once, and per window of `windowMs`. */
export interface JudgeTraceReadLimits {
  inFlight: number;
  perWindow: number;
  windowMs: number;
}

const DEFAULT_LIMITS: JudgeTraceReadLimits = {
  inFlight: JUDGE_TRACE_MAX_READS_IN_FLIGHT,
  perWindow: JUDGE_TRACE_MAX_READS_PER_WINDOW,
  windowMs: JUDGE_TRACE_READ_WINDOW_MS,
};

/**
 * One child's reads of its run's trace: past either limit, a read is answered 429. Counted per
 * window rather than per run, since a run may hold any number of verdicts.
 */
export class JudgeTraceReadBudget {
  static create(
    limits: JudgeTraceReadLimits = DEFAULT_LIMITS,
    now: () => number = () => nowInstant().epochMilliseconds,
  ): JudgeTraceReadBudget {
    return new JudgeTraceReadBudget(limits, now);
  }

  #inFlight = 0;
  #started = 0;
  #windowStart: number;

  private constructor(
    private readonly limits: JudgeTraceReadLimits,
    private readonly now: () => number,
  ) {
    this.#windowStart = now();
  }

  /** A slot for one read when both limits allow it; each claimed slot must be released. */
  claimReadSlot(): { ok: true } | { ok: false; status: 429 } {
    const now = this.now();
    if (now - this.#windowStart >= this.limits.windowMs) {
      this.#windowStart = now;
      this.#started = 0;
    }
    if (this.#inFlight >= this.limits.inFlight || this.#started >= this.limits.perWindow) {
      return { ok: false, status: 429 };
    }
    this.#inFlight += 1;
    this.#started += 1;
    return { ok: true };
  }

  releaseReadSlot(): void {
    this.#inFlight -= 1;
  }
}

/** The reply to one child message. A session that throws answers a refusal, never a hang. */
export async function getJudgeTraceReply({
  message,
  run,
  budget,
  onError,
}: {
  message: unknown;
  run: ScenarioChildJudgeTraceRun;
  /** The child's own, shared by all its messages. */
  budget: JudgeTraceReadBudget;
  onError: (error: unknown) => void;
}): Promise<JudgeTraceReplyResult> {
  if (isJudgeTracePinMessage(message)) {
    const { requestId } = message;
    const outcome = await run.pin(message.traceId).catch((error: unknown) => {
      onError(error);
      return { ok: false, error: "the trace pin could not be checked" };
    });
    return { kind: "reply", reply: { type: JUDGE_TRACE_PIN_ACK_MESSAGE, requestId, ...outcome } };
  }
  if (isJudgeTraceReadMessage(message)) {
    const { requestId } = message;
    const slot = budget.claimReadSlot();
    const outcome = slot.ok
      ? await run
          .read(message.traceId)
          .catch((error: unknown) => {
            onError(error);
            return { status: 503 };
          })
          .finally(() => budget.releaseReadSlot())
      : { status: slot.status };
    return {
      kind: "reply",
      reply: { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId, ...outcome },
    };
  }
  return { kind: "ignored" };
}
