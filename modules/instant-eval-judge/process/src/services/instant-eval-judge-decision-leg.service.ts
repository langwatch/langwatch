/**
 * A routed run's decision-model leg: one send, or one more where the backend retries, under the
 * backend's own deadline, billed as it arrives. Only the caller's stop is rethrown: a timeout is a
 * leg that failed, so the paid legs before it stay billed.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalJudgeDecisionKind,
  InstantEvalJudgeRouteTable,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelAnswer } from "../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalHostedDecisionsChannel } from "../channels/instant-eval-hosted-decisions.channel.ts";
import { abortableSleep, untilAborted } from "../channels/instant-eval-late-answer.channel.ts";
import {
  instantEvalDecisionAnswersOf,
  instantEvalJudgeDecisionTextOf,
  instantEvalJudgeLegPermitOf,
  isInstantEvalJudgeLegStop,
  type InstantEvalJudgeLeg as Leg,
  type InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import { LATE_USAGE_WAIT_MS } from "../rules/instant-eval-late-usage.rules.ts";
import type { InstantEvalJudgeSendSpend } from "./instant-eval-judge-backend-send.service.ts";
import { InstantEvalJudgeLegDeadlineService } from "./instant-eval-judge-leg-deadline.service.ts";

type InstantEvalJudgeDecisionLegInput = Readonly<{
  table: InstantEvalJudgeRouteTable;
  classifier: InstantEvalClassifierChannel | undefined;
  hostedDecisions: InstantEvalHostedDecisionsChannel | undefined;
  limiter: InstantEvalRateLimiter;
  projectId: string;
  plan: Pick<InstantEvalJudgeRoutePlan, "inputView" | "text" | "fullText">;
  signal: AbortSignal | undefined;
  /** Adds a routing flag to the run's. */
  flag: (flag: string) => void;
  /** Bills one send's tokens into the run's spend, or tells it a send went out unread. */
  paid: (spend: InstantEvalJudgeSendSpend) => void;
  /** Told a given-up Decisions send's tokens once they are known; absent, that send is cut off. */
  onLateUsage?:
    | ((spend: { backend: string; inputTokens: number; outputTokens: number }) => void)
    | undefined;
  logger: Pick<Logger, "error">;
}>;

export class InstantEvalJudgeDecisionLegService {
  private constructor(private readonly input: InstantEvalJudgeDecisionLegInput) {}

  static create(input: InstantEvalJudgeDecisionLegInput): InstantEvalJudgeDecisionLegService {
    return new InstantEvalJudgeDecisionLegService(input);
  }

  /** One backend's answer; `text`, a gate's framing or the full trace, replaces the plan's view. */
  async ask({
    backend,
    kind,
    model,
    timeoutMs,
    limitMs,
    retries,
    questions,
    text,
  }: {
    backend: string;
    kind: InstantEvalJudgeDecisionKind;
    model: string | undefined;
    timeoutMs: number;
    /** How many times a send refused with a 429 or a 5xx is made again; none if absent. */
    retries?: number | undefined;
    /** The most the send may take, its wait on the limiter included. */
    limitMs?: number | undefined;
    questions: readonly InstantEvalQuestion[];
    text: string | undefined;
  }): Promise<Leg> {
    const deadline = InstantEvalJudgeLegDeadlineService.create({ timeoutMs, limitMs });
    try {
      return await this.answer({ backend, kind, model, questions, deadline, retries, text });
    } catch (error) {
      if (this.input.signal?.aborted) throw error;
      if (!isInstantEvalJudgeLegStop(error))
        return { outcome: "failed", reason: "classifier_failed", error };
      this.input.flag(`${backend}_timed_out`);
      return {
        outcome: "failed",
        reason: "classifier_provider_unavailable",
        ...(deadline.isTimedOut ? { isTimedOut: true } : {}),
      };
    } finally {
      deadline.stop();
    }
  }

  private async answer({
    backend,
    kind,
    model,
    questions,
    deadline,
    retries = 0,
    text: ownText,
  }: {
    backend: string;
    kind: InstantEvalJudgeDecisionKind;
    model: string | undefined;
    questions: readonly InstantEvalQuestion[];
    deadline: InstantEvalJudgeLegDeadlineService;
    retries: number | undefined;
    text: string | undefined;
  }): Promise<Leg> {
    const text = ownText ?? this.textFor({ backend, kind });
    const send = { backend, kind, model, text, questions, deadline };
    let judgement = await this.call(send);
    for (let retry = 0; retry < retries && judgement?.isRetryable; retry++) {
      const { retryAfterMs = 0 } = judgement;
      if (retryAfterMs >= deadline.leftMs) break;
      if (retryAfterMs > 0)
        await abortableSleep(retryAfterMs, deadline.signalWith(this.input.signal));
      judgement = await this.call(send);
    }
    if (!judgement) {
      this.input.flag(`${backend}_unavailable`);
      return { outcome: "failed", reason: "classifier_provider_unavailable" };
    }
    const { inputTokens, outputTokens = 0, isUsageUnread } = judgement;
    const unread = isUsageUnread ? { isUsageUnread } : {};
    this.input.paid({ backend, inputTokens, outputTokens, ...unread });
    const { skippedReason, refusedQuestionIds: refusedIds } = judgement;
    const refused = refusedIds ? { refusedIds } : {};
    if (skippedReason) return { outcome: "failed", reason: skippedReason, ...refused };
    const { table } = this.input;
    const answers = instantEvalDecisionAnswersOf({ questions, judgement, table });
    if (answers.size === 0) return { outcome: "failed", reason: "classifier_provider_unavailable" };
    if (refusedIds) this.input.flag(`${backend}_partial:classifier_refused`);
    return {
      outcome: "answered",
      backend,
      answers,
      ...refused,
      isTextTruncated: judgement.isTextTruncated,
      ...(judgement.textFitting ? { textFitting: judgement.textFitting } : {}),
      limiterWaitMs: judgement.limiterWaitMs ?? 0,
    };
  }

  /**
   * The decision model's judgement, or undefined when this install holds no channel for it. Each
   * send waits on the limiter with the leg's clock paused, until a stop or a guardrail's limit.
   * A send whose usage was lost once it went out is reported unread, so it keeps its hold.
   */
  private async call({
    backend,
    kind,
    model,
    text,
    questions,
    deadline,
  }: {
    backend: string;
    kind: InstantEvalJudgeDecisionKind;
    model: string | undefined;
    text: string;
    questions: readonly InstantEvalQuestion[];
    deadline: InstantEvalJudgeLegDeadlineService;
  }): Promise<InstantEvalDecisionModelAnswer | undefined> {
    const { classifier, hostedDecisions, projectId } = this.input;
    const signal = deadline.signalWith(this.input.signal);
    const limiter = deadline.pausing({ limiter: this.input.limiter, signal: this.input.signal });
    if (kind === "jev") {
      const onUsageUnread = () =>
        this.input.paid({ backend, inputTokens: 0, outputTokens: 0, isUsageUnread: true });
      return classifier?.classify({ projectId, text, questions, limiter, onUsageUnread }, signal);
    }
    if (!hostedDecisions || !model) return undefined;
    await limiter.acquire(
      instantEvalJudgeLegPermitOf({ projectId, pool: "decisions", text, questions }),
    );
    signal.throwIfAborted();
    const { onLateUsage, paid } = this.input;
    let isSent = false;
    const onSent = () => {
      isSent = true;
    };
    const sending = hostedDecisions.classify(
      {
        text,
        questions,
        model,
        isSystemOne: kind === "systemone",
        stop: signal,
        onSent,
      },
      onLateUsage ? AbortSignal.timeout(LATE_USAGE_WAIT_MS) : signal,
    );
    try {
      return await (onLateUsage ? untilAborted({ answer: sending, signal }) : sending);
    } catch (error) {
      if (signal.aborted && isSent) {
        const late = onLateUsage ? { mayStillBeCharged: true as const } : {};
        paid({ backend, inputTokens: 0, outputTokens: 0, isUsageUnread: true, ...late });
        if (onLateUsage) void this.tellLateUsage({ backend, sending, onLateUsage });
      }
      throw error;
    }
  }

  /** A given-up send's tokens once its answer lands; one that never lands is logged unbilled. */
  private async tellLateUsage({
    backend,
    sending,
    onLateUsage,
  }: {
    backend: string;
    sending: Promise<InstantEvalDecisionModelAnswer>;
    onLateUsage: NonNullable<InstantEvalJudgeDecisionLegInput["onLateUsage"]>;
  }): Promise<void> {
    let error: unknown;
    try {
      const answer = await sending;
      const { inputTokens, outputTokens = 0, skippedReason } = answer;
      if (inputTokens > 0 || outputTokens > 0) {
        onLateUsage({ backend, inputTokens, outputTokens });
        return;
      }
      // The channel logged an unread answer itself. A refusal charges nothing; an outage may have
      // come after the provider ran the call.
      if (answer.isUsageUnread || skippedReason !== "classifier_provider_unavailable") return;
    } catch (failure) {
      error = failure;
    }
    this.input.logger.error(
      { backend, error },
      "Instant Evals decision send given up on never reported its usage; any charge is unbilled",
    );
  }

  /** The planned view, or the full trace, flagged, for a kind the table refuses it. */
  private textFor({
    backend,
    kind,
  }: {
    backend: string;
    kind: InstantEvalJudgeDecisionKind;
  }): string {
    const { plan, table } = this.input;
    const { text, isViewRefused } = instantEvalJudgeDecisionTextOf({ plan, table, kind });
    if (isViewRefused) this.input.flag(`${plan.inputView}_view_refused:${backend}`);
    return text;
  }
}
