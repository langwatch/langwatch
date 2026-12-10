// Worker side of a run child's judge reading its own run's trace over IPC (ADR-229).
// The messages are the contract's; the pin and the read are the run session's.

import {
  isJudgeTracePinMessage,
  isJudgeTraceReadMessage,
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

/** The reply to one child message. A session that throws answers a refusal, never a hang. */
export async function getJudgeTraceReply({
  message,
  run,
  onError,
}: {
  message: unknown;
  run: ScenarioChildJudgeTraceRun;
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
    const outcome = await run.read(message.traceId).catch((error: unknown) => {
      onError(error);
      return { status: 503 };
    });
    return {
      kind: "reply",
      reply: { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId, ...outcome },
    };
  }
  return { kind: "ignored" };
}
