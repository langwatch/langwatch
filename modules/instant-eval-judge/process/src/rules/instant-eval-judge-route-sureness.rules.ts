/**
 * Which first answers of a routed run are compared by how sure they are, and what the comparison
 * decides: the questions to escalate, or a pair's surer leg.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";

import type {
  InstantEvalJudgeAnsweredLeg,
  InstantEvalJudgeRoutePlan,
} from "./instant-eval-judge-route.rules.ts";
import { isUnsureAnswer } from "./instant-eval-judge-sureness.rules.ts";

/**
 * Whether a plan's first send is asked how sure it is: only a threshold compares an LLM's answer.
 * The table refuses a threshold on a gated entry and an LLM in a pair, so neither has one to ask.
 */
export function isInstantEvalJudgeFirstSendCompared(
  plan: Pick<InstantEvalJudgeRoutePlan, "escalateTo" | "threshold">,
): boolean {
  return plan.escalateTo !== undefined && plan.threshold !== undefined;
}

/** These questions when the plan compares its first answers, for a send to ask how sure it is. */
export function instantEvalJudgeComparedIdsOf({
  plan,
  questions,
}: {
  plan: Pick<InstantEvalJudgeRoutePlan, "escalateTo" | "threshold">;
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

/** Per question the pair's surer leg by its kind's rule, the primary's on a tie. */
export function instantEvalJudgeSurerLegsOf({
  questions,
  primary,
  pairWith,
}: {
  questions: readonly InstantEvalQuestion[];
  primary: InstantEvalJudgeAnsweredLeg;
  pairWith: InstantEvalJudgeAnsweredLeg;
}): ReadonlyMap<string, InstantEvalJudgeAnsweredLeg> {
  const surenessOf = (leg: InstantEvalJudgeAnsweredLeg, id: string) =>
    leg.answers.get(id)?.sureness ?? -1;
  return new Map(
    questions.map(({ id }) => [
      id,
      surenessOf(primary, id) >= surenessOf(pairWith, id) ? primary : pairWith,
    ]),
  );
}
