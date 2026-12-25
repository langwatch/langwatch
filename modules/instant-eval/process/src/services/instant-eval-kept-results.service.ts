import { type ErasedTraceLookup, withoutErasedTraces } from "@langwatch/trace-contract";

/** What every stored judgment and result names: its project and its trace. */
interface OfTrace {
  readonly TenantId: string;
  readonly TraceId: string;
}

/**
 * Keeps the judgments and results whose trace still exists: judging can end after the trace was
 * deleted forever (ADR-217 §9). Asked right before each insert; a failed lookup throws, so
 * nothing is kept while it cannot be answered.
 */
export class InstantEvalKeptResultsService<Row extends OfTrace> {
  private constructor(
    private readonly traces: ErasedTraceLookup,
    private readonly rows: { insert(records: readonly Row[]): Promise<void> },
  ) {}

  static create<Row extends OfTrace>({
    traces,
    rows,
  }: {
    traces: ErasedTraceLookup;
    rows: { insert(records: readonly Row[]): Promise<void> };
  }): InstantEvalKeptResultsService<Row> {
    return new InstantEvalKeptResultsService(traces, rows);
  }

  async insert(records: readonly Row[]): Promise<void> {
    for (const projectId of new Set(records.map((record) => record.TenantId))) {
      const kept = await withoutErasedTraces({
        traces: this.traces,
        projectId,
        items: records.filter((record) => record.TenantId === projectId),
        traceIdsOf: ({ TraceId }) => [TraceId],
      });
      if (kept.length > 0) await this.rows.insert(kept);
    }
  }
}
