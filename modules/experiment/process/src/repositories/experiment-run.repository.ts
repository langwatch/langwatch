import type {
  ExperimentRun,
  ExperimentRunAggregate,
  ExperimentRunListInput,
  ExperimentRunLookup,
  ExperimentRunPageInput,
  ExperimentRunListingSummary,
  ExperimentRunSummaryListInput,
  ExperimentRunWorkflowVersion,
  ExperimentRunWithItems,
} from "@langwatch/experiment-contract";

import type { StoredResultCell } from "../rules/experiment-result-feedback-key.rules.ts";
import type { ExperimentRunCell } from "../rules/experiment-run-erasure.rules.ts";

/** The Experiment feature's historical-run read store. */
export abstract class ExperimentRunRepository {
  /** The cells whose target result names one of these traces. */
  abstract findCellsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ExperimentRunCell[]>;
  /** Deletes the verdicts on these cells, and the comparisons of their rows (ADR-217 §12). */
  abstract eraseVerdicts(input: {
    tenantId: string;
    cells: readonly ExperimentRunCell[];
  }): Promise<void>;
  /**
   * Waits until the rows of these runs (`experimentId:runId`) that this erasure replaces are
   * deleted. Throws a wait while a delete still runs; returns where none was asked for.
   */
  abstract settleStateDeletes(input: {
    tenantId: string;
    runKeys: readonly string[];
    erasureId: string;
  }): Promise<void>;
  /** Deletes the target results of these traces; their runs keep every other item (ADR-217). */
  abstract eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void>;

  /**
   * The run's target results on these rows or carrying these traces, as stored now: the part a
   * person's verdict is about. A run that is not found has none.
   */
  abstract findStoredCells(input: {
    tenantId: string;
    experimentId: string;
    runId: string;
    rowIndices: readonly number[];
    traceIds: readonly string[];
  }): Promise<StoredResultCell[]>;

  /**
   * The newest stored target result of this experiment that carries this trace for this target,
   * with the run that holds it. Another experiment's trace is never found.
   */
  abstract findCellOfTrace(input: {
    tenantId: string;
    experimentId: string;
    traceId: string;
    targetId: string;
    /** The row asked for: a cell on it is preferred over another row sharing the trace. */
    rowIndex: number;
  }): Promise<{ runId: string; cell: StoredResultCell; distinctRows: number } | null>;

  abstract findAll(input: ExperimentRunListInput): Promise<Record<string, ExperimentRun[]>>;
  abstract findAggregates(
    input: ExperimentRunListInput,
  ): Promise<Record<string, ExperimentRunAggregate>>;
  /** Each experiment's run count and latest run; every experiment of the project when unnamed. */
  abstract findSummaries(
    input: ExperimentRunSummaryListInput,
  ): Promise<Record<string, ExperimentRunListingSummary>>;
  abstract listPage(
    input: ExperimentRunPageInput,
  ): Promise<{ runs: ExperimentRun[]; totalHits: number }>;
  /** Polling semantics: absence and an unavailable analytical store are null. */
  abstract findRun(input: ExperimentRunLookup): Promise<ExperimentRunWithItems | null>;
  abstract findWorkflowVersions(
    projectId: string,
    versionIds: string[],
  ): Promise<Record<string, ExperimentRunWorkflowVersion>>;
}
