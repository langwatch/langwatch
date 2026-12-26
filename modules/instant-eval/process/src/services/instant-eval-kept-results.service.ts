import { setTimeout as delay } from "node:timers/promises";

import { type ErasedTraceLookup, withoutErasedTraces } from "@langwatch/trace-contract";

/** The waits before a failed lookup is asked again: a caller may drop what it could not keep. */
const LOOKUP_RETRY_DELAYS_MS = [200, 1_000] as const;

/** What every stored judgment and result names: its project and its trace. */
interface OfTrace {
  readonly TenantId: string;
  readonly TraceId: string;
}

/**
 * Keeps the judgments and results whose trace still exists: judging can end after the trace was
 * deleted forever (ADR-217 §9). Asked right before each insert; a failed lookup is asked again,
 * then throws, so nothing is kept while it cannot be answered.
 */
export class InstantEvalKeptResultsService<Row extends OfTrace> {
  private constructor(
    private readonly traces: ErasedTraceLookup,
    private readonly rows: { insert(records: readonly Row[]): Promise<void> },
    private readonly retryDelaysMs: readonly number[],
  ) {}

  static create<Row extends OfTrace>({
    traces,
    rows,
    retryDelaysMs = LOOKUP_RETRY_DELAYS_MS,
  }: {
    traces: ErasedTraceLookup;
    rows: { insert(records: readonly Row[]): Promise<void> };
    retryDelaysMs?: readonly number[];
  }): InstantEvalKeptResultsService<Row> {
    return new InstantEvalKeptResultsService(traces, rows, retryDelaysMs);
  }

  async insert(records: readonly Row[]): Promise<void> {
    for (const projectId of new Set(records.map((record) => record.TenantId))) {
      const kept = await this.keptOf({
        projectId,
        records: records.filter((record) => record.TenantId === projectId),
      });
      if (kept.length > 0) await this.rows.insert(kept);
    }
  }

  private async keptOf({
    projectId,
    records,
  }: {
    projectId: string;
    records: readonly Row[];
  }): Promise<Row[]> {
    const ask = () =>
      withoutErasedTraces({
        traces: this.traces,
        projectId,
        items: records,
        traceIdsOf: ({ TraceId }) => [TraceId],
      });
    for (const delayMs of this.retryDelaysMs) {
      try {
        return await ask();
      } catch {
        await delay(delayMs);
      }
    }
    return ask();
  }
}
