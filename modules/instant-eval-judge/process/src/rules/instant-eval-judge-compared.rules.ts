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

/** Each question whose first answer its plan compares, and the escalation it is compared for. */
export type InstantEvalJudgeCompared = ReadonlyMap<string, string>;

/** These questions when the plan compares its first answers, for a send to ask how sure it is. */
export function instantEvalJudgeComparedOf({
  plan,
  questions,
}: {
  plan: Pick<InstantEvalJudgeRoutePlan, "escalateTo" | "threshold">;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalJudgeCompared {
  const { escalateTo } = plan;
  if (escalateTo === undefined || !isInstantEvalJudgeFirstSendCompared(plan)) return new Map();
  return new Map(questions.map(({ id }) => [id, escalateTo]));
}

/** The compared questions to ask this backend's sureness of; an escalation's answer is final. */
export function instantEvalJudgeComparedIdsOn({
  compared,
  backend,
}: {
  compared: InstantEvalJudgeCompared;
  backend: string;
}): ReadonlySet<string> {
  return new Set([...compared].flatMap(([id, escalateTo]) => (escalateTo === backend ? [] : [id])));
}

/**
 * The questions to escalate, and the backend that already answered each, which is not asked it
 * again as a fallback of the escalation. An answer the escalation's own backend gave, standing in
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
}): Readonly<{ unsure: readonly InstantEvalQuestion[]; answeredBy: ReadonlyMap<string, string> }> {
  if (escalateTo === undefined || threshold === undefined)
    return { unsure: [], answeredBy: new Map() };
  const unsure: InstantEvalQuestion[] = [];
  const answeredBy = new Map<string, string>();
  for (const question of questions) {
    const answer = first.answers.get(question.id);
    const backend = answer && (answer.backend ?? first.backend);
    if (backend === escalateTo) continue;
    if (!isUnsureAnswer({ sureness: answer?.sureness ?? 0, threshold })) continue;
    unsure.push(question);
    if (backend) answeredBy.set(question.id, backend);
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
