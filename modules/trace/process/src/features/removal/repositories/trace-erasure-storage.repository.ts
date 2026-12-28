/** The tables trace erases a trace's rows from; rollups carry no trace id (ADR-217). */
export const TRACE_ERASURE_TABLES = [
  "trace_summaries",
  "stored_spans",
  "span_analytics",
  "trace_analytics",
  "trace_evaluation_analytics",
  "trace_labels",
] as const;

/**
 * Erases trace's own stored rows of named traces: every trace-owned ClickHouse table, and the
 * events of the trace and of the evaluations its collector received (which hold their text).
 * Resolves only once the deletes are done; throws to be retried.
 */
export abstract class TraceErasureStorageRepository {
  abstract eraseTraces(params: { tenantId: string; traceIds: readonly string[] }): Promise<void>;

  /** Per trace that still has any, its rows in those tables and its events. */
  abstract countRows(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>>;
}
