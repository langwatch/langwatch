/**
 * What another module may ask about removed traces, answered by trace's own memory repositories,
 * for a peer's suite that archives and restores traces (ADR-217 §4).
 */
import { nowInstant } from "@langwatch/time";
import type { TraceRemovalReadsApi } from "@langwatch/trace-contract";

import type { TraceRemovalRowState } from "../../features/removal/rules/trace-removal.rules.ts";
import { TraceErasedIngestService } from "../../features/removal/services/trace-erased-ingest.service.ts";
import { MemoryTraceExistenceRepository } from "../../repositories/memory/memory.trace-existence.repository.ts";
import { MemoryTraceRemovalRepository } from "../../repositories/memory/memory.trace-removal.repository.ts";
import { MemoryTraceSpanStore } from "../../repositories/memory/memory.trace-span.store.ts";

export type TraceRemovalReadsOverMemory = {
  api: TraceRemovalReadsApi;
  /** Records a removal or a restore of one trace, as trace's projection writes it. */
  record(input: { projectId: string; traceId: string; state: TraceRemovalRowState }): Promise<void>;
};

export function traceRemovalReadsOverMemory(): TraceRemovalReadsOverMemory {
  const removals = MemoryTraceRemovalRepository.create();
  const existence = MemoryTraceExistenceRepository.create({
    spans: MemoryTraceSpanStore.create(),
    removals,
  });
  const erasedIngest = TraceErasedIngestService.create({ removals });
  return {
    api: {
      findProjectsHoldingRemovedTraces: (input) =>
        existence.findProjectsHoldingRemovedTraces(input),
      findErasedTraceIds: async ({ projectId, traceIds }) => [
        ...(await erasedIngest.currentErasedTraceIds({ tenantId: projectId, traceIds })),
      ],
    },
    record: async ({ projectId, traceId, state }) => {
      const at = nowInstant().epochMilliseconds;
      await removals.insertRows({
        tenantId: projectId,
        rows: [
          {
            tenantId: projectId,
            traceId,
            state,
            occurredAt: at,
            removedAt: at,
            removedByUserId: "user-1",
            eraseAt: null,
            requestId: state === "deleted" ? "request-1" : "",
            updatedAt: at,
          },
        ],
      });
    },
  };
}
