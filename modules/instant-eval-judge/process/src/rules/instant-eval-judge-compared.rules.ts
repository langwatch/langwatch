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

/**
 * The questions to escalate, and the backends that already answered one of them, which no
 * fallback of the escalation asks again. An answer the escalation's own backend gave, standing in
 * for the primary, is final: asking it again would pay twice for one model's answer.
 */
export function instantEvalJudgeUnsureQuestionsOf({
  plan: { escalateTo, threshold },
  questions,
  first,
}: {
  plan: Pick<InstantEvalJudgeRoutePlan, "escalateTo" | "threshold">;
  questions: readonly InstantEvalQuestion[];
  first: InstantEvalJudgeAnsweredLeg;
}): Readonly<{ unsure: readonly InstantEvalQuestion[]; answeredBy: readonly string[] }> {
  if (escalateTo === undefined || threshold === undefined) return { unsure: [], answeredBy: [] };
  const unsure: InstantEvalQuestion[] = [];
  const answeredBy = new Set<string>();
  for (const question of questions) {
    const answer = first.answers.get(question.id);
    const backend = answer && (answer.backend ?? first.backend);
    if (backend === escalateTo) continue;
    if (!isUnsureAnswer({ sureness: answer?.sureness ?? 0, threshold })) continue;
    unsure.push(question);
    if (backend) answeredBy.add(backend);
  }
  return { unsure, answeredBy: [...answeredBy] };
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
