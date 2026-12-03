/** The tables trace erases a trace's rows from; rollups carry no trace id (ADR-217). */
export const TRACE_ERASURE_TABLES = [
  "trace_summaries",
  "stored_spans",
  "span_analytics",
  "trace_analytics",
  "trace_evaluation_analytics",
] as const;

/**
 * Erases trace's own stored rows of named traces: every trace-owned ClickHouse table, and the
 * trace aggregates' events in the event log (which also hold every offloaded span payload).
 * Resolves only once the deletes are done; throws to be retried.
 */
export abstract class TraceErasureStorageRepository {
  abstract eraseTraces(params: { tenantId: string; traceIds: readonly string[] }): Promise<void>;
}
