// Child side of the judge reading its run's own trace through the worker (ADR-229).
// The messages are the contract's; the worker answers them.

import { generate } from "@langwatch/ksuid";
import {
  isJudgeTracePinAckMessage,
  isJudgeTraceReadResultMessage,
  JUDGE_TRACE_PIN_MESSAGE,
  JUDGE_TRACE_READ_MESSAGE,
  type JudgeTracePinOutcome,
  type JudgeTraceReadOutcome,
} from "@langwatch/scenario-contract/judge-trace-child-messages";

/** The IPC-bearing subset of `process`; a fake stands in for it in tests. */
export interface JudgeTraceIpcProcess {
  send?(message: unknown, callback?: (error: Error | null) => void): boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  off(event: "message", listener: (message: unknown) => void): unknown;
}

/** A refused pin; `cause` is the error of a message that could not be sent. */
export type JudgeTracePinAnswer = JudgeTracePinOutcome & { cause?: unknown };

/** A healthy worker answers in milliseconds; the judge's own fetch deadline is longer. */
const JUDGE_TRACE_IPC_TIMEOUT_MS = 30_000;

/** Pins, then reads, the run's trace through the worker that started this child. */
export class JudgeTraceHandoffChannel {
  static create(
    input: { proc?: JudgeTraceIpcProcess; timeoutMs?: number } = {},
  ): JudgeTraceHandoffChannel {
    return new JudgeTraceHandoffChannel(
      input.proc ?? process,
      input.timeoutMs ?? JUDGE_TRACE_IPC_TIMEOUT_MS,
    );
  }

  private constructor(
    private readonly proc: JudgeTraceIpcProcess,
    private readonly timeoutMs: number,
  ) {}

  /** Asks the worker to pin the run's trace id; refused if the worker says no or never answers. */
  async pin(traceId: string): Promise<JudgeTracePinAnswer> {
    const requestId = generate("scenario").toString();
    const answered = await this.request({
      message: { type: JUDGE_TRACE_PIN_MESSAGE, requestId, traceId },
      isReply: (reply) => isJudgeTracePinAckMessage(reply) && reply.requestId === requestId,
      signal: undefined,
    });
    if ("error" in answered) return { ok: false, ...answered };
    const ack = answered.reply;
    if (!isJudgeTracePinAckMessage(ack)) return { ok: false, error: "unexpected reply" };
    return ack.ok ? { ok: true } : { ok: false, error: ack.error };
  }

  /** One read of the pinned trace: the status and spans the judge's fetch answers with. */
  async read(input: {
    traceId: string;
    signal: AbortSignal | undefined;
  }): Promise<JudgeTraceReadOutcome> {
    const requestId = generate("scenario").toString();
    const answered = await this.request({
      message: { type: JUDGE_TRACE_READ_MESSAGE, requestId, traceId: input.traceId },
      isReply: (reply) => isJudgeTraceReadResultMessage(reply) && reply.requestId === requestId,
      signal: input.signal,
    });
    const result = "reply" in answered ? answered.reply : undefined;
    if (!isJudgeTraceReadResultMessage(result)) return { status: 504 };
    return { status: result.status, ...(result.spans ? { spans: result.spans } : {}) };
  }

  /** Sends one message and waits for its reply; an abort of `signal` rejects with its reason. */
  private request({
    message,
    isReply,
    signal,
  }: {
    message: unknown;
    isReply: (reply: unknown) => boolean;
    signal: AbortSignal | undefined;
  }): Promise<{ reply: unknown } | { error: string; cause?: unknown }> {
    const { proc, timeoutMs } = this;
    if (typeof proc.send !== "function") {
      return Promise.resolve({ error: "no IPC channel to the worker" });
    }
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = (settle: () => void): void => {
        clearTimeout(timer);
        proc.off("message", listener);
        signal?.removeEventListener("abort", onAbort);
        settle();
      };
      const listener = (reply: unknown): void => {
        if (isReply(reply)) finish(() => resolve({ reply }));
      };
      const onAbort = (): void => finish(() => reject(signal?.reason));
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      timer = setTimeout(
        () => finish(() => resolve({ error: "the worker did not answer" })),
        timeoutMs,
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      proc.on("message", listener);
      proc.send?.(message, (error) => {
        if (!error) return;
        finish(() =>
          resolve({ error: "the message could not be sent to the worker", cause: error }),
        );
      });
    });
  }
}
