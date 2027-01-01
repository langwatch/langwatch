import type { TraceApi } from "@langwatch/trace-contract";

/** Something evaluation is about to store, and the trace it is of when it names one. */
interface OfTrace {
  tenantId: string;
  traceId?: string | null | undefined;
}

/**
 * Which evaluations are of a trace deleted forever (ADR-217 §9): their runs, events and offloaded
 * inputs hold the trace's content, so none of them is stored.
 */
export class EvaluationErasedTraceService {
  private constructor(private readonly traces: Pick<TraceApi, "findErasedTraceIds">) {}

  static create({
    traces,
  }: {
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): EvaluationErasedTraceService {
    return new EvaluationErasedTraceService(traces);
  }

  async isErased(evaluation: OfTrace): Promise<boolean> {
    return (await this.withoutErased([evaluation], (one) => one)).length === 0;
  }

  /** The same, asked of the store itself: a failed lookup throws, for a write that can be left. */
  async isConfirmedErased({ tenantId, traceId }: Required<OfTrace>): Promise<boolean> {
    if (!traceId) return false;
    const lookup = { projectId: tenantId, traceIds: [traceId], strict: true };
    return (await this.traces.findErasedTraceIds(lookup)).length > 0;
  }

  /** The entries whose trace was not deleted, in order: one lookup per project among them. */
  async withoutErased<Entry>(
    entries: readonly Entry[],
    traceOf: (entry: Entry) => OfTrace,
  ): Promise<Entry[]> {
    const asked = new Map<string, Set<string>>();
    for (const { tenantId, traceId } of entries.map(traceOf)) {
      if (traceId) asked.set(tenantId, (asked.get(tenantId) ?? new Set<string>()).add(traceId));
    }
    const erased = new Map<string, ReadonlySet<string>>();
    for (const [projectId, traceIds] of asked) {
      const found = await this.traces.findErasedTraceIds({ projectId, traceIds: [...traceIds] });
      erased.set(projectId, new Set(found));
    }
    return entries.filter((entry) => {
      const { tenantId, traceId } = traceOf(entry);
      return !traceId || !erased.get(tenantId)?.has(traceId);
    });
  }
}
