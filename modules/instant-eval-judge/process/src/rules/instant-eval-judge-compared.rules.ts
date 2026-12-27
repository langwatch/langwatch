/**
 * What the router does with how sure its first answers are: which questions compare them, which
 * answers are too unsure to keep, and which leg of a pair is the surer one.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalJudgeStepsOf,
  type InstantEvalJudgeRouteStep,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

import {
  isInstantEvalJudgeFirstSendCompared,
  type InstantEvalJudgeAnsweredLeg,
  type InstantEvalJudgeRoutePlan,
} from "./instant-eval-judge-route.rules.ts";
import { isUnsureAnswer } from "./instant-eval-judge-sureness.rules.ts";

/** Each question whose answers its plan compares, and the last step, whose answer is final. */
export type InstantEvalJudgeCompared = ReadonlyMap<string, string>;

/** These questions when the plan compares its first answers, for a send to ask how sure it is. */
export function instantEvalJudgeComparedOf({
  plan,
  questions,
}: {
  plan: Pick<InstantEvalJudgeRoutePlan, "primary" | "escalateTo" | "threshold" | "steps">;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalJudgeCompared {
  const last = instantEvalJudgeStepsOf(plan).at(-1);
  if (last === undefined || !isInstantEvalJudgeFirstSendCompared(plan)) return new Map();
  return new Map(questions.map(({ id }) => [id, last.backend]));
}

/** The compared questions to ask this backend's sureness of; the last step's answer is final. */
export function instantEvalJudgeComparedIdsOn({
  compared,
  backend,
}: {
  compared: InstantEvalJudgeCompared;
  backend: string;
}): ReadonlySet<string> {
  return new Set([...compared].flatMap(([id, last]) => (last === backend ? [] : [id])));
}

/** Per question, every backend that answered it: none of them is asked it again. */
export type InstantEvalJudgeAnsweredBy = ReadonlyMap<string, ReadonlySet<string>>;

/** What a step's ask answered: the step's place in the plan, and its answers. */
export type InstantEvalJudgeStepLeg = Readonly<{ at: number; leg: InstantEvalJudgeAnsweredLeg }>;

/**
 * The questions the step at `at` is asked, and every backend that answered each so far. An answer
 * is held to the threshold of the step whose backend gave it, even one standing in for an earlier
 * step, and is final from the last step. A step is never asked what it answered.
 */
export function instantEvalJudgeUnsureQuestionsOf({
  steps,
  at,
  questions,
  answered,
}: {
  steps: readonly InstantEvalJudgeRouteStep[];
  at: number;
  questions: readonly InstantEvalQuestion[];
  /** The steps that answered so far, the latest first. */
  answered: readonly InstantEvalJudgeStepLeg[];
}): Readonly<{
  unsure: readonly InstantEvalQuestion[];
  answeredBy: InstantEvalJudgeAnsweredBy;
}> {
  const unsure: InstantEvalQuestion[] = [];
  const answeredBy = new Map<string, ReadonlySet<string>>();
  for (const question of questions) {
    const given = answered.flatMap((step) => {
      const answer = step.leg.answers.get(question.id);
      const backend = answer?.backend ?? step.leg.backend;
      return answer ? [{ at: step.at, backend, sureness: answer.sureness }] : [];
    });
    const [latest] = given;
    if (!latest) {
      unsure.push(question);
      continue;
    }
    const ownStep = steps.findIndex((step) => step.backend === latest.backend);
    const threshold = steps[ownStep === -1 ? latest.at : ownStep]?.threshold;
    if (threshold === undefined || latest.backend === steps[at]?.backend) continue;
    if (!isUnsureAnswer({ sureness: latest.sureness, threshold })) continue;
    unsure.push(question);
    answeredBy.set(question.id, new Set(given.map(({ backend }) => backend)));
  }
  return { unsure, answeredBy };
}

/** Of the legs that answered, at least one, the surest of this question; the first on a tie. */
export function instantEvalJudgeSurerLegOf({
  questionId,
  legs,
}: {
  questionId: string;
  legs: readonly InstantEvalJudgeAnsweredLeg[];
}): InstantEvalJudgeAnsweredLeg {
  const surenessIn = (leg: InstantEvalJudgeAnsweredLeg) =>
    leg.answers.get(questionId)?.sureness ?? -1;
  return legs.reduce((best, leg) => (surenessIn(leg) > surenessIn(best) ? leg : best));
}
