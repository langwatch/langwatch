/**
 * What each failed attempt at a run's page used up of the run's ceiling. A failed page is judged
 * again under the same intent, so its next attempt reads here what is no longer left.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 */

/** One page's failed attempts, summed: bills and whole holds of sends with no usage back. */
export type InstantEvalPageAttempts = Readonly<{ page: number; usedNanoUsd: number }>;

export interface InstantEvalPageAttemptsRepository {
  /** Adds one failed attempt to its page's total. Throws when it cannot be kept. */
  add(input: { runId: string } & InstantEvalPageAttempts): Promise<void>;
  /** The run's pages that failed at least once; throws when they cannot be read. */
  findByRun(input: { runId: string }): Promise<InstantEvalPageAttempts[]>;
}
