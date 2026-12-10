// Worker side of a run child's judge reading its own run's trace over IPC (ADR-229).
// The messages are the contract's; the pin and the read are the run session's.

import {
  isJudgeTracePinMessage,
  isJudgeTraceReadMessage,
  JUDGE_TRACE_MAX_READS_IN_FLIGHT,
  JUDGE_TRACE_MAX_READS_PER_RUN,
  JUDGE_TRACE_PIN_ACK_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
  type JudgeTracePinAckMessage,
  type JudgeTraceReadResultMessage,
} from "@langwatch/scenario-contract/judge-trace-child-messages";

import type { ScenarioChildJudgeTraceRun } from "./scenario-child.channel.ts";

/** What one child message gets: a reply, or nothing when it is not a judge trace request. */
export type JudgeTraceReplyResult =
  | { kind: "reply"; reply: JudgeTracePinAckMessage | JudgeTraceReadResultMessage }
  | { kind: "ignored" };

/** One child's reads of its run's trace: past either limit, a read is answered 429. */
export class JudgeTraceReadBudget {
  static create(
    limits: { inFlight: number; total: number } = {
      inFlight: JUDGE_TRACE_MAX_READS_IN_FLIGHT,
      total: JUDGE_TRACE_MAX_READS_PER_RUN,
    },
  ): JudgeTraceReadBudget {
    return new JudgeTraceReadBudget(limits);
  }

  #inFlight = 0;
  #started = 0;

  private constructor(private readonly limits: { inFlight: number; total: number }) {}

  /** A slot for one read when both limits allow it; each claimed slot must be released. */
  claimReadSlot(): { ok: true } | { ok: false; status: 429 } {
    if (this.#inFlight >= this.limits.inFlight || this.#started >= this.limits.total) {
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
