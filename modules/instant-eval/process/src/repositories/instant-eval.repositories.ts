import type { EvalResultsFillRepository } from "./eval-results-fill.repository.ts";
import type { EvalResultsRepository } from "./eval-results.repository.ts";
import type { InstantEvalBudgetReservationsRepository } from "./instant-eval-budget-reservations.repository.ts";
import type { InstantEvalCancellationRepository } from "./instant-eval-cancellation.repository.ts";
import type { InstantEvalJudgmentsRepository } from "./instant-eval-judgments.repository.ts";
import type { InstantEvalPageAttemptsRepository } from "./instant-eval-page-attempts.repository.ts";
import type { InstantEvalRunRepository } from "./instant-eval-run.repository.ts";

/**
 * Every store this module owns: the run's own row and its judgements, every kept result and its
 * upgrade copy, the cancellation hints, the free-budget holds and the failed page attempts. The
 * classifier's token buckets are the judge's.
 */
export interface InstantEvalRepositories {
  readonly runs: InstantEvalRunRepository;
  readonly judgments: InstantEvalJudgmentsRepository;
  readonly evalResults: EvalResultsRepository;
  /** The upgrade's copy of the older results into the table recall reads. */
  readonly evalResultsFill: EvalResultsFillRepository;
  readonly cancellations: InstantEvalCancellationRepository;
  readonly budgetReservations: InstantEvalBudgetReservationsRepository;
  /** What failed attempts at a run's pages used up of its ceiling. */
  readonly pageAttempts: InstantEvalPageAttemptsRepository;
}
