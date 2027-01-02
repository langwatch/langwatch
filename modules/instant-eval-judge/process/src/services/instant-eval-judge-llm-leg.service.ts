/**
 * A routed run's LLM leg: one call per question on the full text, in parallel, each billed as it
 * arrives. Only the caller's stop is rethrown, once every send has settled so a late answer is
 * billed first; any other throw is that question's skip.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalJudgeJob,
  InstantEvalQuestion,
  InstantEvalSkipReason,
  InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalRateLimiter } from "../channels/instant-eval-classifier.channel.ts";
import { abortableSleep } from "../channels/instant-eval-late-answer.channel.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmJudgeRequest,
  InstantEvalLlmLateUsage,
} from "../channels/instant-eval-llm-judge.channel.ts";
import { instantEvalTextFittingFieldOf } from "../rules/instant-eval-classifier-text.rules.ts";
import {
  instantEvalJudgeLegPermitOf,
  type InstantEvalJudgeRoutedAnswer,
} from "../rules/instant-eval-judge-route.rules.ts";
import { findInstantEvalLlmVerdicts } from "../rules/instant-eval-judge-sureness.rules.ts";
import { instantEvalLlmSurenessOf } from "../rules/instant-eval-llm-sureness.rules.ts";
import { instantEvalQuestionsReasonOf } from "../rules/instant-eval-model-refusal.rules.ts";
import type { InstantEvalJudgeSendSpend } from "./instant-eval-judge-backend-send.service.ts";

type InstantEvalJudgeLlmCall = Pick<
  InstantEvalLlmJudgeRequest,
  "wire" | "model" | "timeoutMs" | "reasoningEffort" | "maxOutputTokens"
>;

/** The answers read, the reason one is missing, and whether any ran out of time. */
type InstantEvalJudgeLlmLegAnswers = Readonly<{
  answers: ReadonlyMap<string, InstantEvalJudgeRoutedAnswer>;
  reason: InstantEvalSkipReason;
  /** What cutting the text cost, when any question's send had it cut. */
  textFitting?: InstantEvalTextFitting;
  isTimedOut?: true;
  /** The questions the model refused to judge. */
  refusedIds?: readonly string[];
}>;

type InstantEvalJudgeLlmLegInput = Readonly<{
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
  projectId: string;
  job: InstantEvalJudgeJob;
  /** The full trace: an LLM leg never reads a shorter view. */
  text: string;
  signal: AbortSignal | undefined;
  /** How many times a question's send refused with a 429 or a 5xx is made again; none if absent. */
  retries?: number | undefined;
  /** The most one question may take, its waits on the limiter included. */
  limitMs?: number | undefined;
  logger: Pick<Logger, "error">;
  /** Bills one answer's tokens into the run's spend, or tells it a send went out unread. */
  paid: (spend: Omit<InstantEvalJudgeSendSpend, "backend">) => void;
  /** Told the tokens of a send given up on, once they are known. */
  onLateUsage?: InstantEvalLlmLateUsage | undefined;
}>;

/** A send whose limit ran out while it waited on the limiter: nothing was sent or billed. */
const WAITED_TOO_LONG: InstantEvalLlmJudgeAnswer = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  isTimedOut: true,
  inputTokens: 0,
  outputTokens: 0,
};

export class InstantEvalJudgeLlmLegService {
  private constructor(private readonly input: InstantEvalJudgeLlmLegInput) {}

  static create(input: InstantEvalJudgeLlmLegInput): InstantEvalJudgeLlmLegService {
    return new InstantEvalJudgeLlmLegService(input);
  }

  /**
   * Each question's answer. A question in `comparedIds` is also asked how sure the model is, and
   * reads as unsure when it did not say; any other answer is compared with nothing, so it is sure.
   */
  async ask({
    call,
    questions,
    comparedIds,
  }: {
    call: InstantEvalJudgeLlmCall;
    questions: readonly InstantEvalQuestion[];
    comparedIds?: ReadonlySet<string> | undefined;
  }): Promise<InstantEvalJudgeLlmLegAnswers> {
    const sends = questions.map((question) =>
      this.askOne({ call, question, asksSureness: comparedIds?.has(question.id) === true }),
    );
    // Every send settles before a stop is rethrown, so an answer landing after it is billed too.
    await Promise.allSettled(sends);
    const sent = await Promise.all(sends);
    const answers = new Map<string, InstantEvalJudgeRoutedAnswer>();
    const fittings: (InstantEvalTextFitting | undefined)[] = [];
    const reasons: InstantEvalSkipReason[] = [];
    const refusedIds: string[] = [];
    const isTimedOut = sent.some((answer) => answer.outcome === "skipped" && answer.isTimedOut);
    sent.forEach((answer, at) => {
      if (answer.outcome !== "answered") {
        reasons.push(answer.reason);
        if (answer.reason === "classifier_refused") refusedIds.push(questions[at]!.id);
        return;
      }
      fittings.push(answer.textFitting);
      const question = questions[at]!;
      const [verdict] = findInstantEvalLlmVerdicts({ question, value: answer });
      if (!verdict) {
        reasons.push("classifier_failed");
        return;
      }
      const isCompared = comparedIds?.has(question.id) === true;
      const sureness = isCompared ? instantEvalLlmSurenessOf(answer.statedPercent) : 1;
      answers.set(question.id, { verdict, sureness });
    });
    return {
      answers,
      reason: instantEvalQuestionsReasonOf(reasons),
      ...instantEvalTextFittingFieldOf(fittings),
      ...(isTimedOut ? { isTimedOut } : {}),
      ...(refusedIds.length > 0 ? { refusedIds } : {}),
    };
  }

  /** One question, sent again after a refusal while a retry and the call's own time are left. */
  private async askOne({
    call,
    question,
    asksSureness,
  }: {
    call: InstantEvalJudgeLlmCall;
    question: InstantEvalQuestion;
    asksSureness: boolean;
  }): Promise<InstantEvalLlmJudgeAnswer> {
    const { retries = 0, limitMs } = this.input;
    const startedAt = performance.now();
    // A wait on the limiter is not the provider's time, but it is a guardrail's.
    let waitedMs = 0;
    const onWaited = (ms: number) => {
      waitedMs += ms;
    };
    // What a send may still take once `aheadMs` more have gone by.
    const leftAfter = (aheadMs: number) => {
      const spentMs = Math.ceil(performance.now() - startedAt) + aheadMs;
      const timeoutMs = Math.floor(call.timeoutMs - spentMs + waitedMs);
      const leftMs = limitMs === undefined ? undefined : limitMs - spentMs;
      return { timeoutMs, leftMs, isOver: Math.min(timeoutMs, leftMs ?? timeoutMs) <= 0 };
    };
    let answer = await this.sendOne({ call, question, asksSureness, limitMs, onWaited });
    for (let retry = 0; retry < retries; retry++) {
      if (answer.outcome !== "skipped" || !answer.isRetryable) return answer;
      // The wait the refusal named is the send's own time, unlike one on the limiter.
      const { retryAfterMs = 0 } = answer;
      if (leftAfter(retryAfterMs).isOver) return answer;
      if (retryAfterMs > 0) await abortableSleep(retryAfterMs, this.input.signal);
      // Read again: a wait can end later than asked.
      const { timeoutMs, leftMs, isOver } = leftAfter(0);
      if (isOver) return answer;
      const again = { ...call, timeoutMs };
      answer = await this.sendOne({
        call: again,
        question,
        asksSureness,
        limitMs: leftMs,
        onWaited,
      });
    }
    return answer;
  }

  /** One send of the full text, so each one draws on the limiter. */
  private async sendOne({
    call,
    question,
    asksSureness,
    limitMs,
    onWaited,
  }: {
    call: InstantEvalJudgeLlmCall;
    question: InstantEvalQuestion;
    asksSureness: boolean;
    limitMs: number | undefined;
    /** Told how long the send waited on the limiter. */
    onWaited: (ms: number) => void;
  }): Promise<InstantEvalLlmJudgeAnswer> {
    const { llmJudge, limiter, projectId, job, text, signal, onLateUsage } = this.input;
    const limit = limitMs === undefined ? undefined : AbortSignal.timeout(limitMs);
    const startedAt = performance.now();
    let isSent = false;
    try {
      const permit = instantEvalJudgeLegPermitOf({
        projectId,
        pool: "llm",
        text,
        questions: [question],
      });
      const stops = [signal, limit].filter((stop) => stop !== undefined);
      await limiter.acquire(permit, stops.length > 0 ? AbortSignal.any(stops) : undefined);
      const waitedMs = performance.now() - startedAt;
      onWaited(waitedMs);
      const leftMs = Math.floor((limitMs ?? Infinity) - waitedMs);
      if (leftMs <= 0) return WAITED_TOO_LONG;
      const answer = await llmJudge.judge(
        {
          ...call,
          timeoutMs: Math.min(call.timeoutMs, leftMs),
          job,
          question,
          text,
          ...(asksSureness ? { asksSureness } : {}),
          ...(onLateUsage ? { onLateUsage } : {}),
          onSent: () => {
            isSent = true;
          },
        },
        ...(signal ? [signal] : []),
      );
      this.bill(answer);
      return answer;
    } catch (error) {
      if (signal?.aborted) throw this.stopped({ error, isSent });
      if (limit?.aborted) return WAITED_TOO_LONG;
      this.input.logger.error({ wire: call.wire, error }, "Instant Evals LLM judge leg threw");
      return { outcome: "skipped", reason: "classifier_failed", inputTokens: 0, outputTokens: 0 };
    }
  }

  private bill(answer: InstantEvalLlmJudgeAnswer): void {
    const { inputTokens, outputTokens } = answer;
    const isUsageUnread = answer.outcome === "skipped" && answer.isUsageUnread === true;
    const late = isUsageUnread && "isTimedOut" in answer ? this.lateCharge : {};
    this.input.paid({
      inputTokens,
      outputTokens,
      ...(isUsageUnread ? { isUsageUnread } : {}),
      ...late,
    });
  }

  /** The caller's stop; a call already out was charged an amount not known yet, so it says so. */
  private stopped({ error, isSent }: { error: unknown; isSent: boolean }): unknown {
    if (isSent) {
      const unread = { inputTokens: 0, outputTokens: 0, isUsageUnread: true };
      this.input.paid({ ...unread, ...this.lateCharge });
    }
    return error;
  }

  /** Marks a send given up on while open, when its usage is still told once it comes. */
  private get lateCharge(): Pick<InstantEvalJudgeSendSpend, "mayStillBeCharged"> {
    return this.input.onLateUsage ? { mayStillBeCharged: true } : {};
  }
}
