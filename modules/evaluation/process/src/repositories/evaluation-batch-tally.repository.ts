import type { BatchItemOutcome } from "../rules/evaluation-batch.rules.ts";
import type { BatchWindowKey } from "./evaluation-batch-window.repository.ts";

/** How a window's sent items were judged so far. */
export type BatchTally = Readonly<Record<BatchItemOutcome, number>>;

/**
 * Each batch window's judged, capped and failed items, counted as their runs settle and kept for
 * a while: read only for a window none of whose runs records the window (ADR-261 §7).
 */
export interface EvaluationBatchTallyRepository {
  /** Counts one settled item once, as its latest outcome, in one atomic write. */
  increment(
    input: BatchWindowKey & { evaluationId: string; outcome: BatchItemOutcome; ttlMs: number },
  ): Promise<void>;
  /** The tallies of the listed windows, in their order; null where none is kept. */
  findTallies(input: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
  }): Promise<(BatchTally | null)[]>;
}
