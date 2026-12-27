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
  /**
   * Whether `every` question asked already has an answer that stands when this gives none, or only
   * `some` question of the run has one: how long a guardrail may still wait before returning it.
   */
  held?: "every" | "some" | undefined;
  /** What a decision model leaves out goes to the next fallback too, as what an LLM leaves out. */
  isRestPassedOn?: boolean;
  /** A step after the first with one behind it, so a guardrail leaves that one its time. */
  isMiddleStep?: boolean;
}>;

/** Models a guardrail may ask in turn when its entry lists no steps; steps have the time only. */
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

  /** False once a guardrail without steps has asked all the models it may; else always true. */
  get isRetryLeft(): boolean {
    return !this.isGuardrail || this.input.plan.steps !== undefined || this.asked < GUARDRAIL_TRIES;
  }

  /**
   * Whether the step at `at` may still be asked: a try is left and, where an unsure answer would be
   * returned without it, time too. A third step is not started with too little to finish in.
   */
  isStepLeft({ at, held }: { at: number; held: InstantEvalJudgeAsk["held"] }): boolean {
    if (!this.isRetryLeft) return false;
    const leftMs = this.heldLimitMs(held);
    if (leftMs === undefined) return true;
    const needsLastStepTime = at >= GUARDRAIL_TRIES && held === "every";
    return needsLastStepTime ? leftMs >= GUARDRAIL_JUDGE_LIMITS.lastStepMinMs : leftMs > 0;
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
   * The backends to ask in turn, each with the most its send may take, but those with no question
   * left at their turn. It ends when a guardrail's retry or the ask's time is spent; a first try is
   * short only while another model is free to ask.
   */
  *turnsOf(
    ask: InstantEvalJudgeAsk & { isNeeded: (backend: string) => boolean },
  ): Generator<{ candidate: string; limitMs: number | undefined }> {
    const [candidates, later] = this.modelsOf(ask);
    const isFree = (name: string) => this.isOn(name) && ask.isNeeded(name);
    let isFirst = ask.isFirstTry ?? false;
    for (const [at, candidate] of candidates.entries()) {
      if (!ask.isNeeded(candidate)) continue;
      const behind = [...candidates.slice(at + 1), ...later];
      const isAnotherLeft = behind.filter(isFree).some((name) => name !== candidate);
      const isFirstSend = isFirst;
      // A switched-off backend sends nothing, so it is no try.
      if (this.isOn(candidate)) {
        if (!this.takesTry({ isFirst })) return;
        isFirst = false;
      }
      const limitMs = this.limitOf({ ask, isAnotherLeft, isFirstSend });
      const isFallback = at > 0 || candidate !== ask.backend;
      if (isFallback && limitMs === 0) return;
      yield { candidate, limitMs: limitMs === 0 ? 1 : limitMs };
    }
  }

  /** An ask's own models and those of the steps after it; with its retry held, only its first. */
  private modelsOf(ask: InstantEvalJudgeAsk): [readonly string[], readonly string[]] {
    if (ask.isRetryHeld) return [[ask.backend], []];
    return [this.candidatesOf(ask), this.laterOf(ask)];
  }

  /** Counts a model asked, false when no try is left; a first try beside another counts once. */
  private takesTry({ isFirst }: { isFirst: boolean }): boolean {
    if (!isFirst && !this.isRetryLeft) return false;
    this.asked = Math.max(this.asked, 1) + (isFirst ? 0 : 1);
    return true;
  }

  private limitOf({
    ask,
    isAnotherLeft,
    isFirstSend,
  }: {
    ask: InstantEvalJudgeAsk;
    isAnotherLeft: boolean;
    isFirstSend: boolean;
  }): number | undefined {
    const heldLimitMs = this.heldLimitMs(ask.held);
    if (!isAnotherLeft) return heldLimitMs;
    if (ask.isMiddleStep && this.isGuardrail) {
      return this.leftUntil(GUARDRAIL_JUDGE_LIMITS.middleStepByMs);
    }
    const { steps, firstSendLimitMs } = this.input.plan;
    if (!steps || isFirstSend) return this.shortLimitMs ?? heldLimitMs;
    // A first step's fallbacks share its time, so it ends by then whoever answers for it.
    const isFirstStep = ask.next !== undefined && firstSendLimitMs !== undefined;
    return isFirstStep ? this.leftUntil(firstSendLimitMs) : heldLimitMs;
  }

  /** What is left for a guardrail's ask before the answers it holds are returned. */
  private heldLimitMs(held: InstantEvalJudgeAsk["held"]): number | undefined {
    if (!this.isGuardrail || !held) return undefined;
    const { escalateByMs, answerByMs } = GUARDRAIL_JUDGE_LIMITS;
    return this.leftUntil(held === "every" ? escalateByMs : answerByMs);
  }

  /** The time left until `ms` into the run, none below 0; whole ms, as a timeout signal takes. */
  private leftUntil(ms: number): number {
    return Math.max(0, Math.floor(ms - (performance.now() - this.startedAt)));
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
