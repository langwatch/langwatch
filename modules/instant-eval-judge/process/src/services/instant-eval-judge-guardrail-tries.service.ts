/**
 * Which models one routed run asks in turn. A guardrail check asks a first model and at most one
 * more, or its steps where the entry lists them, and its first try is short while another can
 * still be asked; any other run asks them all.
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
  plan: Pick<InstantEvalJudgeRoutePlan, "fallbacks" | "firstSendLimitMs" | "gate" | "steps">;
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
  /** A step after the first with one behind it, so a guardrail leaves that one its time. */
  isMiddleStep?: boolean;
}>;

/** The models a guardrail may ask in turn when its entry lists no steps. */
const GUARDRAIL_TRIES = 2;

export class InstantEvalJudgeGuardrailTriesService {
  private readonly startedAt = performance.now();
  private asked: InstantEvalJudgeTriesState = 0;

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

  /** False once a guardrail has asked all the models it may; always true for any other run. */
  get isRetryLeft(): boolean {
    const tries = Math.max(GUARDRAIL_TRIES, this.input.plan.steps?.length ?? 0);
    return !this.isGuardrail || this.asked < tries;
  }

  /**
   * Whether the step at `at` may still be asked: a try is left and, where an unsure answer would be
   * returned without it, time too. A third step is not started with too little to finish in.
   */
  isStepLeft({ at, isAnswerKept }: { at: number; isAnswerKept: boolean }): boolean {
    if (!this.isRetryLeft) return false;
    const leftMs = this.escalationLimitMs;
    if (leftMs === undefined || !isAnswerKept) return true;
    return at < GUARDRAIL_TRIES ? leftMs > 0 : leftMs >= GUARDRAIL_JUDGE_LIMITS.lastStepMinMs;
  }

  /** The first of these backends that is switched on, else the first; empty when there is none. */
  findNext(backends: readonly string[]): readonly string[] {
    const on = backends.filter((name) => this.isOn(name));
    return (on.length > 0 ? on : backends).slice(0, 1);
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
        this.asked = isFirst ? Math.max(this.asked, 1) : Math.max(this.asked, 1) + 1;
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
    if (ask.isMiddleStep && isAnotherLeft && this.isGuardrail) {
      return Math.max(1, this.leftUntil(GUARDRAIL_JUDGE_LIMITS.middleStepByMs));
    }
    const firstLimitMs = isAnotherLeft ? this.shortLimitMs : undefined;
    return firstLimitMs ?? (ask.isAnswerKept ? this.escalationLimitMs : undefined);
  }

  /** What is left for a guardrail's escalation. */
  private get escalationLimitMs(): number | undefined {
    return this.isGuardrail ? this.leftUntil(GUARDRAIL_JUDGE_LIMITS.escalateByMs) : undefined;
  }

  /** The time left until `ms` into the run; whole ms, as a timeout signal takes no less. */
  private leftUntil(ms: number): number {
    return Math.floor(ms - (performance.now() - this.startedAt));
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
