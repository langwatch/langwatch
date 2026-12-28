import type { Authorization } from "@langwatch/authorization";
import type { RetentionDaysProvider } from "@langwatch/clickhouse-client";
import type {
  EvaluationOutcome,
  EvaluationOutcomeCursor,
  EvaluationRunData,
  EvaluationRunLookup,
  TraceEvaluationData,
} from "@langwatch/evaluation-contract";

/** A run lookup fenced by a proof instead of a bare tenant id (ruling AGG-EVAL-PROOF). */
export type EvaluationRunProofLookup = Omit<EvaluationRunLookup, "tenantId"> &
  Readonly<{ authorization: Authorization }>;

/** A fenced run lookup with the tenant retention its unbounded fallback is floored at. */
export type EvaluationRunFloorLookup = EvaluationRunProofLookup &
  Readonly<{ retention: EvaluationRetentionLookup }>;

/** An offloaded inputs object a run's marker names, by its key and content hash (ADR-172). */
export type OffloadedInputObject = Readonly<{ key: string; sha256: string }>;

export interface TraceRunsErasure {
  tenantId: string;
  traceIds: readonly string[];
  /**
   * Runs of these traces stored just now, erased even when no read finds them yet. Their deletes
   * are sent whatever was sent before, and not waited for: the traces' runs are hidden already.
   */
  evaluationIds?: readonly string[] | undefined;
}

/** Private persistence port for the Evaluation server package. */
export abstract class EvaluationRunRepository {
  /** Erases every run of these traces and its events (ADR-217); safe to repeat, throws to retry. */
  abstract eraseTraces(input: TraceRunsErasure): Promise<void>;
  /**
   * The offloaded inputs objects runs of these traces name and no run of another trace names: the
   * objects are content-addressed, so the same inputs elsewhere keep theirs (ADR-217).
   */
  abstract findInputObjectsOnlyOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<OffloadedInputObject[]>;
  abstract upsert(input: {
    data: EvaluationRunData;
    tenantId: string;
    retentionDays?: number;
  }): Promise<void>;
  abstract upsertBatch(
    input: { data: EvaluationRunData; tenantId: string; retentionDays?: number }[],
  ): Promise<void>;
  /** Throws `EvaluationNotFoundError` when no project the proof reads holds the run. */
  abstract getByEvaluationId(input: EvaluationRunFloorLookup): Promise<EvaluationRunData>;
  /** Runs on the trace scheduled in the last `lookbackDays` (7 by default). */
  abstract findByTraceId(input: {
    authorization: Authorization;
    traceId: string;
    lookbackDays?: number;
  }): Promise<EvaluationRunData[]>;
  /**
   * The latest version of each run on any of the traces, unordered; absent traces add nothing.
   * `withoutInputs` leaves the heavy inputs out, for a read that needs only the verdicts.
   */
  abstract findTraceEvaluations(input: {
    authorization: Authorization;
    traceIds: readonly string[];
    withoutInputs?: boolean;
  }): Promise<TraceEvaluationData[]>;
  /** Finished runs on a trace whose last event is at or after `sinceMs`, after the cursor. */
  abstract findOutcomesSince(input: {
    authorization: Authorization;
    sinceMs: number;
    after: EvaluationOutcomeCursor | null;
    limit: number;
  }): Promise<EvaluationOutcome[]>;
  /** The newest inputs in the first project the proof reads that holds the run. */
  abstract findInputs(input: {
    authorization: Authorization;
    evaluationId: string;
  }): Promise<EvaluationInputsRead | null>;
}

/** One run's inputs and the project its row was read from (the member, on an aggregate). */
export type EvaluationInputsRead = { tenantId: string; inputs: Record<string, unknown> | null };

/** Each tenant's retention, which the ClickHouse run read floors its partition scan at. */
export interface EvaluationRetentionLookup extends RetentionDaysProvider {
  /** What the floor falls back to when the tenant's retention cannot be read. */
  getPlatformDefaultRetentionDays(): number;
}
