/**
 * The steps after a plan's first: each is asked the questions still unsure or unanswered, and its
 * answer replaces the earlier one. One that fails or runs out of time leaves them to the next.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalJudgeStepsOf,
  type InstantEvalJudgeRouteStep,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

import {
  instantEvalJudgeComparedOf,
  instantEvalJudgeUnsureQuestionsOf,
  type InstantEvalJudgeAnsweredBy,
  type InstantEvalJudgeCompared,
  type InstantEvalJudgeStepLeg,
} from "../rules/instant-eval-judge-compared.rules.ts";
import type {
  InstantEvalJudgeAnsweredLeg,
  InstantEvalJudgeLeg as Leg,
  InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import type {
  InstantEvalJudgeAsk,
  InstantEvalJudgeGuardrailTriesService,
} from "./instant-eval-judge-guardrail-tries.service.ts";

/** For one model of a pair: what it refused and the other model answered, so it is settled. */
export type InstantEvalJudgeBeside = Readonly<{
  settledAfter: (input: {
    questions: readonly InstantEvalQuestion[];
    leg: Leg;
  }) => Promise<ReadonlySet<string>>;
}>;

/** A backend asked these questions, then its fallbacks but those in `skip`. */
export type InstantEvalJudgeQuestionsAsk = InstantEvalJudgeAsk &
  Readonly<{
    questions: readonly InstantEvalQuestion[];
    /** The questions whose answers the run compares; the last step's are compared with nothing. */
    compared?: InstantEvalJudgeCompared;
    /** A later step's: the backends that already answered a question, not asked it again. */
    answeredBy?: InstantEvalJudgeAnsweredBy;
    /** A first send's: the questions a later step of their plan asks; `next` decides if absent. */
    laterStepIds?: ReadonlySet<string> | undefined;
    /** A pair's. */
    beside?: InstantEvalJudgeBeside;
    /** A later step's: the full trace, which a decision model judges in place of the view. */
    text?: string;
  }>;

type InstantEvalJudgeStepLegsInput = Readonly<{
  plan: InstantEvalJudgeRoutePlan;
  tries: Pick<InstantEvalJudgeGuardrailTriesService, "state" | "isStepLeft" | "findNext">;
  /** Adds a routing flag to the run's. */
  flag: (flag: string) => void;
  ask: (input: InstantEvalJudgeQuestionsAsk) => Promise<Leg>;
}>;

/** The answers, latest step first, the last step's leg and the questions a later step answered. */
type InstantEvalJudgeStepLegs = Readonly<{
  legs: InstantEvalJudgeAnsweredLeg[];
  last: Leg;
  escalated: number;
}>;

/** Which of a step's questions, or of the run's, already have an answer to return. */
function heldOf({
  unsure,
  answeredBy,
  isAnyAnswered,
}: {
  unsure: readonly InstantEvalQuestion[];
  answeredBy: InstantEvalJudgeAnsweredBy;
  isAnyAnswered: boolean;
}): InstantEvalJudgeAsk["held"] {
  if (!isAnyAnswered) return undefined;
  return unsure.every(({ id }) => answeredBy.has(id)) ? "every" : "some";
}

export class InstantEvalJudgeStepLegsService {
  private constructor(private readonly input: InstantEvalJudgeStepLegsInput) {}

  static create(input: InstantEvalJudgeStepLegsInput): InstantEvalJudgeStepLegsService {
    return new InstantEvalJudgeStepLegsService(input);
  }

  /** The steps behind `first`; a question none of them answers keeps its latest answer. */
  async askAfter({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first: Leg;
  }): Promise<InstantEvalJudgeStepLegs> {
    const steps = instantEvalJudgeStepsOf(this.input.plan);
    const answered: InstantEvalJudgeStepLeg[] = [];
    let last = first;
    if (first.outcome === "answered") answered.push({ at: 0, leg: first });
    for (let at = 1; at < steps.length; at++) {
      const step = instantEvalJudgeUnsureQuestionsOf({ steps, at, questions, answered });
      if (step.unsure.length === 0) continue;
      const held = heldOf({ ...step, isAnyAnswered: answered.length > 0 });
      if (!this.input.tries.isStepLeft({ at, held })) {
        if (held) this.input.flag("escalation_skipped");
        break;
      }
      last = await this.askStep({ steps, at, ...step, held });
      if (last.outcome === "answered") answered.unshift({ at, leg: last });
    }
    const later = answered.filter(({ at }) => at > 0);
    const isPassedOn = ({ id }: InstantEvalQuestion) =>
      later.some(({ leg }) => leg.answers.has(id));
    const escalated = questions.filter(isPassedOn).length;
    return { legs: answered.map(({ leg }) => leg), last, escalated };
  }

  /**
   * One later step on the questions left to it. Its fallbacks never ask another step, nor a backend
   * what it answered; all but the last step are asked how sure they are.
   */
  private async askStep({
    steps,
    at,
    unsure,
    answeredBy,
    held,
  }: {
    steps: readonly InstantEvalJudgeRouteStep[];
    at: number;
    unsure: readonly InstantEvalQuestion[];
    answeredBy: InstantEvalJudgeAnsweredBy;
    held: InstantEvalJudgeAsk["held"];
  }): Promise<Leg> {
    const { backend } = steps[at]!;
    const others = steps.map((step) => step.backend).filter((name) => name !== backend);
    const behind = steps.slice(at + 1).map((step) => step.backend);
    const isMiddleStep = behind.length > 0;
    if (at === 1 && !held) this.input.flag("primary_failed");
    const leg = await this.input.ask({
      backend,
      questions: unsure,
      text: this.input.plan.fullText,
      skip: others,
      isFirstTry: this.input.tries.state === 0,
      answeredBy,
      isRestPassedOn: true,
      ...(held ? { held } : {}),
      ...(isMiddleStep
        ? {
            isMiddleStep,
            next: this.input.tries.findNext(behind)[0],
            compared: instantEvalJudgeComparedOf({ plan: this.input.plan, questions: unsure }),
          }
        : {}),
    });
    const answers = leg.outcome === "answered" ? leg.answers.size : 0;
    if (!isMiddleStep && held && answers < unsure.length) {
      this.input.flag("escalation_failed");
    }
    return leg;
  }
}
