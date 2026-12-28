import type { CanonicalLogRecord } from "@langwatch/log-contract";
import type { TraceApi } from "@langwatch/trace-contract";

type OfTrace = Pick<CanonicalLogRecord, "tenantId" | "correlationTraceId" | "wireTraceId">;

/**
 * Which log records belong to a trace deleted forever, by the trace they were correlated to or
 * the one their sender named (ADR-217 §9). Log stores none of them.
 */
export class LogErasedTraceService {
  private constructor(private readonly traces: Pick<TraceApi, "findErasedTraceIds">) {}

  static create({
    traces,
  }: {
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): LogErasedTraceService {
    return new LogErasedTraceService(traces);
  }

  /** The entries whose traces were not deleted, in order: one lookup per project among them. */
  async withoutErased<Entry>(
    entries: readonly Entry[],
    recordOf: (entry: Entry) => OfTrace,
  ): Promise<Entry[]> {
    const asked = new Map<string, Set<string>>();
    for (const record of entries.map(recordOf)) {
      const traceIds = asked.get(record.tenantId) ?? new Set<string>();
      for (const traceId of traceIdsOf(record)) traceIds.add(traceId);
      if (traceIds.size > 0) asked.set(record.tenantId, traceIds);
    }
    const erased = new Map<string, ReadonlySet<string>>();
    for (const [projectId, traceIds] of asked) {
      const found = await this.traces.findErasedTraceIds({ projectId, traceIds: [...traceIds] });
      erased.set(projectId, new Set(found));
    }
    return entries.filter((entry) => {
      const record = recordOf(entry);
      return !traceIdsOf(record).some((traceId) => erased.get(record.tenantId)?.has(traceId));
    });
  }
}

const traceIdsOf = ({ correlationTraceId, wireTraceId }: OfTrace): string[] =>
  [correlationTraceId, wireTraceId].filter((traceId) => traceId !== "");
