/**
 * What the router does with how sure its first answers are: which questions compare them, which
 * answers are too unsure to keep, and which leg of a pair is the surer one.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";

import {
  isInstantEvalJudgeFirstSendCompared,
  type InstantEvalJudgeAnsweredLeg,
  type InstantEvalJudgeRoutePlan,
} from "./instant-eval-judge-route.rules.ts";
import { isUnsureAnswer } from "./instant-eval-judge-sureness.rules.ts";

/** These questions when the plan compares its first answers, for a send to ask how sure it is. */
export function instantEvalJudgeComparedIdsOf({
  plan,
  questions,
}: {
  plan: InstantEvalJudgeRoutePlan;
  questions: readonly InstantEvalQuestion[];
}): ReadonlySet<string> {
  const compared = isInstantEvalJudgeFirstSendCompared(plan) ? questions : [];
  return new Set(compared.map(({ id }) => id));
}

/** The questions whose first answer is missing or under the threshold; none without a threshold. */
export function instantEvalJudgeUnsureQuestionsOf({
  plan: { escalateTo, threshold },
  questions,
  answers,
}: {
  plan: Pick<InstantEvalJudgeRoutePlan, "escalateTo" | "threshold">;
  questions: readonly InstantEvalQuestion[];
  answers: InstantEvalJudgeAnsweredLeg["answers"];
}): InstantEvalQuestion[] {
  if (escalateTo === undefined || threshold === undefined) return [];
  return questions.filter(({ id }) =>
    isUnsureAnswer({ sureness: answers.get(id)?.sureness ?? 0, threshold }),
  );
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
