/**
 * Which models one routed run asks in turn. A guardrail check asks a first model and at most one
 * more, and its first try is short while another can still be asked; any other run asks them all.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  GUARDRAIL_JUDGE_LIMITS,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";

import type {
  InstantEvalJudgeRoutePlan,
  InstantEvalJudgeTriesState,
} from "../rules/instant-eval-judge-route.rules.ts";

type InstantEvalJudgeGuardrailTriesInput = Readonly<{
  plan: Pick<InstantEvalJudgeRoutePlan, "fallbacks" | "firstSendLimitMs" | "gate">;
  table: Pick<InstantEvalJudgeRouteTable, "backends">;
}>;

/** One ask of a run: a backend, then its enabled fallbacks but those in `skip`. */
export type InstantEvalJudgeAsk = Readonly<{
  backend: string;
  skip?: readonly string[];
  isFirstTry?: boolean;
  /** Asked when all of these fail. */
  next?: string | undefined;
  /** The ask beside this one keeps a guardrail's one retry, so this one has its full time. */
  isRetryHeld?: boolean;
  /** An unsure answer stands when this gives none, so a guardrail leaves the time to return it. */
  isAnswerKept?: boolean;
}>;

export class InstantEvalJudgeGuardrailTriesService {
  private readonly startedAt = performance.now();
  private asked: InstantEvalJudgeTriesState = "none";

  private constructor(private readonly input: InstantEvalJudgeGuardrailTriesInput) {}

  static create(input: InstantEvalJudgeGuardrailTriesInput): InstantEvalJudgeGuardrailTriesService {
    return new InstantEvalJudgeGuardrailTriesService(input);
  }

  get isGuardrail(): boolean {
    return this.input.plan.firstSendLimitMs !== undefined;
  }

  get state(): InstantEvalJudgeTriesState {
    return this.asked;
  }

  /** False once a guardrail has asked its one retry; always true for any other run. */
  get isRetryLeft(): boolean {
    return !this.isGuardrail || this.asked !== "retried";
  }

  /** Whether an unsure answer may still be escalated: a retry and time are left for it. */
  get isEscalationLeft(): boolean {
    return this.isRetryLeft && (this.escalationLimitMs ?? 1) > 0;
  }

  /** Takes over what a first send shared with other kinds has asked. */
  resume(state: InstantEvalJudgeTriesState): void {
    this.asked = state;
  }

  /** Whether this ask keeps a guardrail's one retry from the ask beside it. */
  holdsRetry(ask: InstantEvalJudgeAsk): boolean {
    const models = new Set([...this.candidatesOf(ask), ...this.laterOf(ask)]);
    return this.isGuardrail && [...models].filter((name) => this.isOn(name)).length > 1;
  }

  /**
   * The backends to ask in turn, each with the most its send may take. It ends when a guardrail's
   * retry is spent; a first try is short only while a retry of another model is free for it.
   */
  *turnsOf(
    ask: InstantEvalJudgeAsk,
  ): Generator<{ candidate: string; limitMs: number | undefined }> {
    const candidates = ask.isRetryHeld ? [ask.backend] : this.candidatesOf(ask);
    const later = ask.isRetryHeld ? [] : this.laterOf(ask);
    let isFirst = ask.isFirstTry ?? false;
    for (const [at, candidate] of candidates.entries()) {
      // A switched-off backend sends nothing, so it is no try.
      if (this.isOn(candidate)) {
        if (!isFirst && !this.isRetryLeft) return;
        if (!isFirst) this.asked = "retried";
        else if (this.asked === "none") this.asked = "first";
        isFirst = false;
      }
      const isAnotherLeft = [...candidates.slice(at + 1), ...later].some(
        (name) => name !== candidate && this.isOn(name),
      );
      yield { candidate, limitMs: this.limitOf({ ask, isAnotherLeft }) };
    }
  }

  private limitOf({
    ask,
    isAnotherLeft,
  }: {
    ask: InstantEvalJudgeAsk;
    isAnotherLeft: boolean;
  }): number | undefined {
    const firstLimitMs = isAnotherLeft ? this.shortLimitMs : undefined;
    return firstLimitMs ?? (ask.isAnswerKept ? this.escalationLimitMs : undefined);
  }

  /** What is left for a guardrail's escalation; whole ms, as a timeout signal takes no less. */
  private get escalationLimitMs(): number | undefined {
    if (!this.isGuardrail) return undefined;
    const elapsedMs = performance.now() - this.startedAt;
    return Math.floor(GUARDRAIL_JUDGE_LIMITS.escalateByMs - elapsedMs);
  }

  /** A guardrail's gate's limit: its part of the first try's time, so the retry keeps its own. */
  get gateLimitMs(): number | undefined {
    return this.isGuardrail ? GUARDRAIL_JUDGE_LIMITS.gateSendMs : undefined;
  }

  /** A first try's limit while a retry is free: what a gate before it leaves of that time. */
  private get shortLimitMs(): number | undefined {
    const { firstSendLimitMs, gate } = this.input.plan;
    if (firstSendLimitMs === undefined || !this.isRetryLeft) return undefined;
    return gate ? firstSendLimitMs - GUARDRAIL_JUDGE_LIMITS.gateSendMs : firstSendLimitMs;
  }

  private laterOf({ backend, next }: InstantEvalJudgeAsk): string[] {
    return next === undefined ? [] : this.candidatesOf({ backend: next, skip: [backend] });
  }

  private candidatesOf({ backend, skip = [] }: InstantEvalJudgeAsk): string[] {
    const fallbacks = this.input.plan.fallbacks[backend] ?? [];
    return [backend, ...fallbacks].filter((name) => !skip.includes(name));
  }

  private isOn(backend: string): boolean {
    return this.input.table.backends[backend]?.enabled === true;
  }
}
