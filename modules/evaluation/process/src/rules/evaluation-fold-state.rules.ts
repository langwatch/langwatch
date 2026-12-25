/**
 * Whether a folded state holds an evaluation. Every event the folds apply names one, so a state
 * without its id folded only audit results, and no row is written for it. ADR-245.
 */
export function holdsEvaluation(state: { evaluationId: string }): boolean {
  return state.evaluationId !== "";
}
