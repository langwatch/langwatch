import { TraceErasureStorageRepository } from "../../features/removal/repositories/trace-erasure-storage.repository.ts";

/**
 * Records each erase and holds the rows a test says a trace still has; `failNext` makes the next
 * erase throw, as a storage outage would.
 */
export class MemoryTraceErasureStorageRepository extends TraceErasureStorageRepository {
  readonly erased: { tenantId: string; traceIds: string[] }[] = [];
  readonly #rows = new Map<string, { tenantId: string; traceId: string; rows: number }>();
  #failures = 0;

  static create(): MemoryTraceErasureStorageRepository {
    return new MemoryTraceErasureStorageRepository();
  }

  failNext(times = 1): void {
    this.#failures = times;
  }

  seedRows(left: { tenantId: string; traceId: string; rows: number }): void {
    this.#rows.set(`${left.tenantId}/${left.traceId}`, left);
  }

  async countRows({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    return new Map(
      [...this.#rows.values()]
        .filter((left) => left.tenantId === tenantId && traceIds.includes(left.traceId))
        .map((left) => [left.traceId, left.rows]),
    );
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
    for (const traceId of traceIds) this.#rows.delete(`${tenantId}/${traceId}`);
  }
}
