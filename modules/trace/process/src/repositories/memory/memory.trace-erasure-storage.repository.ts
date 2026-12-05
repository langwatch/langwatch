import { TraceErasureStorageRepository } from "../../features/removal/repositories/trace-erasure-storage.repository.ts";

/** Records each erase; `failNext` makes the next erase throw, as a storage outage would. */
export class MemoryTraceErasureStorageRepository extends TraceErasureStorageRepository {
  readonly erased: { tenantId: string; traceIds: string[] }[] = [];
  #failures = 0;

  static create(): MemoryTraceErasureStorageRepository {
    return new MemoryTraceErasureStorageRepository();
  }

  failNext(times = 1): void {
    this.#failures = times;
  }

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (this.#failures > 0) {
      this.#failures -= 1;
      throw new Error("The trace storage did not answer the delete");
    }
    this.erased.push({ tenantId, traceIds: [...traceIds] });
  }
}
