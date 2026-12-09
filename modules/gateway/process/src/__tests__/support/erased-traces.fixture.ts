import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";

/** Trace as a writer asks it: none of a project's traces is deleted until `deleteForever`. */
export class ErasedTraces {
  readonly #deleted = new Set<string>();
  readonly findErasedTraceIds: TraceApi["findErasedTraceIds"] = async ({ projectId, traceIds }) =>
    traceIds.filter((traceId) => this.#deleted.has(JSON.stringify([projectId, traceId])));

  readonly api: TraceApi = createApiFixture<TraceApi>({
    findErasedTraceIds: this.findErasedTraceIds,
  });

  deleteForever({ projectId, traceId }: { projectId: string; traceId: string }): void {
    this.#deleted.add(JSON.stringify([projectId, traceId]));
  }
}
