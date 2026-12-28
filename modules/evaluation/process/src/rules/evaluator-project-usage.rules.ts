/**
 * How one project's evaluators of a type are ordered: by id, then the non-guardrail run first.
 * Spec: modules/evaluation/specs/evaluator-platform-usage.feature
 */
type ProjectEvaluator = Readonly<{ evaluatorId: string; guardrail: boolean }>;

export function compareProjectEvaluators(a: ProjectEvaluator, b: ProjectEvaluator): number {
  if (a.evaluatorId !== b.evaluatorId) return a.evaluatorId < b.evaluatorId ? -1 : 1;
  return Number(a.guardrail) - Number(b.guardrail);
}
