import type { AppendStore } from "@langwatch/eventing";
import type {
  ExperimentRun,
  ExperimentRunAggregate,
  ExperimentRunPageInput,
  ExperimentRunListingSummary,
  ExperimentRunWithItems,
  ExperimentRunWorkflowVersion,
} from "@langwatch/experiment-contract";
import { z } from "zod";

import type { ClickHouseExperimentRunResultRecord } from "../../eventing/experiment-run-result-storage.projection.ts";
import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";
import {
  COMPARISON_INPUT_FIELDS,
  type ExperimentRunCell,
  runKeyOfCell,
} from "../../rules/experiment-run-erasure.rules.ts";
import { ExperimentRunRepository } from "../experiment-run.repository.ts";
import type { ExperimentWorkflowVersionRepository } from "../experiment-workflow-version.repository.ts";

const evaluationInputsSchema = z.record(z.string(), z.unknown());

/**
 * `experiment_run_items` over a map, for a GDPR erasure to find and erase. Run history is a
 * ClickHouse aggregation over those rows, which this tier does not compute: it answers no runs
 * rather than a half-built history.
 */
export class MemoryExperimentRunRepository extends ExperimentRunRepository {
  static create(input: {
    workflowVersions: ExperimentWorkflowVersionRepository;
  }): MemoryExperimentRunRepository {
    return new MemoryExperimentRunRepository(input.workflowVersions);
  }

  readonly #items = new Map<string, ClickHouseExperimentRunResultRecord>();

  protected constructor(private readonly workflowVersions: ExperimentWorkflowVersionRepository) {
    super();
  }

  /** Where a run's result projection writes: one row per result, a redelivery replacing its own. */
  itemStore(): AppendStore<ClickHouseExperimentRunResultRecord> {
    const keep = (item: ClickHouseExperimentRunResultRecord): void => {
      this.#items.set(`${item.TenantId}\n${item.ProjectionId}`, item);
    };
    return {
      append: async (item) => keep(item),
      bulkAppend: async (items) => items.forEach(keep),
    };
  }

  /** Every stored result row, in the order first written. */
  findEveryItem(): ClickHouseExperimentRunResultRecord[] {
    return [...this.#items.values()];
  }

  async findCellsOfTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ExperimentRunCell[]> {
    const cells = this.findEveryItem()
      .filter((item) => isOfTraces({ item, tenantId, traceIds }))
      .map(cellOf);
    return [...new Map(cells.map((cell) => [cellKey(cell), cell])).values()];
  }

  /** The cells' own verdicts, and the comparisons judged over their rows' outputs. */
  async eraseVerdicts({
    tenantId,
    cells,
  }: {
    tenantId: string;
    cells: readonly ExperimentRunCell[];
  }): Promise<void> {
    const cellKeys = new Set(cells.map(cellKey));
    const rowKeys = new Set(cells.map(rowKey));
    this.#erase((item) => {
      if (item.TenantId !== tenantId || item.ResultType !== "evaluator") return false;
      const cell = cellOf(item);
      return cellKeys.has(cellKey(cell)) || (rowKeys.has(rowKey(cell)) && isComparison(item));
    });
  }

  /** A run's row is gone as soon as it is deleted here. */
  async settleStateDeletes(): Promise<void> {}

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    this.#erase((item) => isOfTraces({ item, tenantId, traceIds }));
  }

  async findStoredCells({
    tenantId,
    experimentId,
    runId,
    rowIndices,
    traceIds,
  }: {
    tenantId: string;
    experimentId: string;
    runId: string;
    rowIndices: readonly number[];
    traceIds: readonly string[];
  }): Promise<StoredResultCell[]> {
    return this.findEveryItem()
      .filter(
        (item) =>
          item.TenantId === tenantId &&
          item.ExperimentId === experimentId &&
          item.RunId === runId &&
          item.ResultType === "target" &&
          (rowIndices.includes(item.RowIndex) ||
            (item.TraceId !== null && traceIds.includes(item.TraceId))),
      )
      .map((item) => ({
        rowIndex: item.RowIndex,
        targetId: item.TargetId,
        traceId: item.TraceId ? item.TraceId : null,
        entry: parseRecord(item.DatasetEntry) ?? {},
        predicted: parseRecord(item.Predicted) ?? null,
      }));
  }

  async findCellOfTrace({
    tenantId,
    experimentId,
    traceId,
    targetId,
    rowIndex,
  }: {
    tenantId: string;
    experimentId: string;
    traceId: string;
    targetId: string;
    rowIndex: number;
  }): Promise<{ runId: string; cell: StoredResultCell; distinctRows: number } | null> {
    // Newest first, as the ClickHouse read orders it.
    const matching = this.findEveryItem()
      .filter(
        (candidate) =>
          candidate.TenantId === tenantId &&
          candidate.ExperimentId === experimentId &&
          candidate.ResultType === "target" &&
          candidate.TraceId === traceId &&
          candidate.TargetId === targetId,
      )
      .toSorted((a, b) => b.OccurredAt.getTime() - a.OccurredAt.getTime());
    const item = matching.find((candidate) => candidate.RowIndex === rowIndex) ?? matching[0];
    if (!item) return null;
    return {
      distinctRows: new Set(matching.map((candidate) => candidate.RowIndex)).size,
      runId: item.RunId,
      cell: {
        rowIndex: item.RowIndex,
        targetId: item.TargetId,
        traceId: item.TraceId ? item.TraceId : null,
        entry: parseRecord(item.DatasetEntry) ?? {},
        predicted: parseRecord(item.Predicted) ?? null,
      },
    };
  }

  findAll(): Promise<Record<string, ExperimentRun[]>> {
    return Promise.resolve({});
  }

  findAggregates(): Promise<Record<string, ExperimentRunAggregate>> {
    return Promise.resolve({});
  }

  findSummaries(): Promise<Record<string, ExperimentRunListingSummary>> {
    return Promise.resolve({});
  }

  listPage(_input: ExperimentRunPageInput): Promise<{ runs: ExperimentRun[]; totalHits: number }> {
    return Promise.resolve({ runs: [], totalHits: 0 });
  }

  findRun(): Promise<ExperimentRunWithItems | null> {
    return Promise.resolve(null);
  }

  findWorkflowVersions(
    projectId: string,
    versionIds: string[],
  ): Promise<Record<string, ExperimentRunWorkflowVersion>> {
    return this.workflowVersions.findByIds({ projectId, versionIds });
  }

  #erase(isErased: (item: ClickHouseExperimentRunResultRecord) => boolean): void {
    for (const [key, item] of this.#items) if (isErased(item)) this.#items.delete(key);
  }
}

function isOfTraces({
  item,
  tenantId,
  traceIds,
}: {
  item: ClickHouseExperimentRunResultRecord;
  tenantId: string;
  traceIds: readonly string[];
}): boolean {
  return item.TenantId === tenantId && item.TraceId !== null && traceIds.includes(item.TraceId);
}

/** A comparison's inputs hold other targets' outputs, as the ClickHouse erase tells one. */
function isComparison({ EvaluationInputs }: ClickHouseExperimentRunResultRecord): boolean {
  if (EvaluationInputs === null) return false;
  const inputs = evaluationInputsSchema.safeParse(JSON.parse(EvaluationInputs));
  return inputs.success && COMPARISON_INPUT_FIELDS.some((field) => field in inputs.data);
}

const cellOf = (item: ClickHouseExperimentRunResultRecord): ExperimentRunCell => ({
  experimentId: item.ExperimentId,
  runId: item.RunId,
  index: item.RowIndex,
  targetId: item.TargetId,
});
const rowKey = (cell: ExperimentRunCell): string => `${runKeyOfCell(cell)}\n${cell.index}`;
const cellKey = (cell: ExperimentRunCell): string => `${rowKey(cell)}\n${cell.targetId}`;

function parseRecord(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const parsed: unknown = JSON.parse(value);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}
