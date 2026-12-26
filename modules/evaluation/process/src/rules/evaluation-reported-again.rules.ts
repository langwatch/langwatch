/**
 * Whether a run already holds a report made after this one, so this one arrived late: a retried
 * report is accepted after the report that replaced it. A report starts and ends a run at its own
 * time, which tells it from a run that was started and completed. Equal times: the last wins.
 */
export function holdsLaterReport({
  run,
  reportedAt,
}: {
  run: Readonly<{ startedAt: number | null; completedAt: number | null }>;
  reportedAt: number;
}): boolean {
  if (run.completedAt === null || run.startedAt !== run.completedAt) return false;
  return reportedAt < run.completedAt;
}

/**
 * Whether a folded state holds an evaluation. Every event the folds apply names one, so a state
 * without its id folded only audit results, and no row is written for it. ADR-245.
 */
export function holdsEvaluation(state: { evaluationId: string }): boolean {
  return state.evaluationId !== "";
}
