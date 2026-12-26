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

/** One ask of a backend and its fallbacks, leaving out those in `skip`. */
export type InstantEvalJudgeAsk = Readonly<{
  backend: string;
  skip?: readonly string[];
  isFirstTry?: boolean;
  /** Asked when all of these fail. */
  next?: string | undefined;
  /** An unsure answer stands when this gives none, so a guardrail leaves the time to return it. */
  isAnswerKept?: boolean;
}>;

type InstantEvalJudgeGuardrailTriesInput = Readonly<{
  plan: Pick<InstantEvalJudgeRoutePlan, "fallbacks" | "firstSendLimitMs">;
  table: Pick<InstantEvalJudgeRouteTable, "backends">;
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

  /**
   * A backend, then its enabled fallbacks but those in `skip`, each with the most its send may
   * take. It ends when a guardrail's retry is spent.
   */
  *turnsOf({
    backend,
    skip = [],
    isFirstTry = false,
    next,
    isAnswerKept = false,
  }: InstantEvalJudgeAsk): Generator<{ candidate: string; limitMs: number | undefined }> {
    const candidates = this.candidatesOf({ backend, skip });
    const later = next === undefined ? [] : this.candidatesOf({ backend: next, skip: [backend] });
    let isFirst = isFirstTry;
    for (const [at, candidate] of candidates.entries()) {
      // A switched-off backend sends nothing, so it is no try.
      if (this.isOn(candidate)) {
        if (!isFirst && !this.isRetryLeft) return;
        if (!isFirst) this.asked = "retried";
        else if (this.asked === "none") this.asked = "first";
        isFirst = false;
      }
      const isAnotherLeft = [...candidates.slice(at + 1), ...later].some((name) => this.isOn(name));
      yield { candidate, limitMs: this.limitOf({ isAnotherLeft, isAnswerKept }) };
    }
  }

  private limitOf({
    isAnotherLeft,
    isAnswerKept,
  }: {
    isAnotherLeft: boolean;
    isAnswerKept: boolean;
  }): number | undefined {
    const firstLimitMs = isAnotherLeft ? this.shortLimitMs : undefined;
    return firstLimitMs ?? (isAnswerKept ? this.escalationLimitMs : undefined);
  }

  /** A guardrail's first try's limit, for a send another model is asked after. */
  get shortLimitMs(): number | undefined {
    return this.isRetryLeft ? this.input.plan.firstSendLimitMs : undefined;
  }

  /** What is left for a guardrail's escalation; whole ms, as a timeout signal takes no less. */
  private get escalationLimitMs(): number | undefined {
    if (!this.isGuardrail) return undefined;
    const elapsedMs = performance.now() - this.startedAt;
    return Math.floor(GUARDRAIL_JUDGE_LIMITS.escalateByMs - elapsedMs);
  }

  private candidatesOf({ backend, skip }: { backend: string; skip: readonly string[] }): string[] {
    const fallbacks = this.input.plan.fallbacks[backend] ?? [];
    return [backend, ...fallbacks].filter((name) => !skip.includes(name));
  }

  private isOn(backend: string): boolean {
    return this.input.table.backends[backend]?.enabled === true;
  }
}
