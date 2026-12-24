import { createTenantId, type FoldProjectionStore } from "@langwatch/eventing";
/**
 * @vitest-environment node
 * The guard around a trace fold's store is transparent for a trace that still exists.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import { TraceErasedWriteService } from "../../features/removal/services/trace-erased-write.service.ts";
import { MemoryTraceErasureStorageRepository } from "../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../repositories/memory/memory.trace-removal.repository.ts";
import { erasedTraceFoldStore } from "../erased-trace.store.ts";

type State = { spans: number; digest?: string };

/** A store that stamps what it wrote on the state it answers, as the analytics fold's does. */
function stampingStore() {
  const written: State[] = [];
  const store: FoldProjectionStore<State> = {
    get: async () => ({ kind: "empty" }),
    store: async (state) => {
      written.push(state);
      return { ...state, digest: "rows-1" };
    },
  };
  const guarded = erasedTraceFoldStore({
    store,
    erasedWrites: TraceErasedWriteService.create({
      removals: MemoryTraceRemovalRepository.create(),
      storage: MemoryTraceErasureStorageRepository.create(),
    }),
  });
  return { guarded, written };
}

describe("erasedTraceFoldStore", () => {
  describe("given a trace that was never deleted", () => {
    it("writes the state and answers what the store under it answered", async () => {
      const { guarded, written } = stampingStore();

      const answer = await guarded.store(
        { spans: 1 },
        { aggregateId: "trace-1", tenantId: createTenantId("triage") },
      );

      expect(written).toEqual([{ spans: 1 }]);
      expect(answer).toEqual({ spans: 1, digest: "rows-1" });
    });
  });
});
