import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";

type LeftoverSweep = { traceIds: Set<string>; done: Promise<void> };

/**
 * Erases what an earlier attempt of a write stored of a trace deleted since (ADR-217 §9.15). Late
 * writes of a project share the sweep that has not begun; one that begins after a write asked
 * sees everything stored before it. A trace that holds no row costs the count and no delete.
 */
export class TraceErasedLeftoverService {
  readonly #storage: TraceErasureStorageRepository;
  /** Per tenant, the sweep that has not begun, and the last one asked for. */
  readonly #waiting = new Map<string, LeftoverSweep>();
  readonly #last = new Map<string, Promise<void>>();

  private constructor(storage: TraceErasureStorageRepository) {
    this.#storage = storage;
  }

  static create({
    storage,
  }: {
    storage: TraceErasureStorageRepository;
  }): TraceErasedLeftoverService {
    return new TraceErasedLeftoverService(storage);
  }

  /** Resolves once none of the traces has a row; throws to be retried. */
  eraseLeftovers({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const sweep = this.#waiting.get(tenantId) ?? this.#planSweep(tenantId);
    for (const traceId of traceIds) sweep.traceIds.add(traceId);
    return sweep.done;
  }

  #planSweep(tenantId: string): LeftoverSweep {
    const traceIds = new Set<string>();
    const done = this.#sweepAfter({
      previous: this.#last.get(tenantId) ?? Promise.resolve(),
      tenantId,
      traceIds,
    }).finally(() => {
      if (this.#last.get(tenantId) === done) this.#last.delete(tenantId);
    });
    const sweep = { traceIds, done };
    this.#waiting.set(tenantId, sweep);
    this.#last.set(tenantId, done);
    return sweep;
  }

  async #sweepAfter({
    previous,
    tenantId,
    traceIds,
  }: {
    previous: Promise<void>;
    tenantId: string;
    traceIds: ReadonlySet<string>;
  }): Promise<void> {
    // A failed sweep fails the writes that asked for it, not the ones waiting behind it.
    await previous.catch(() => undefined);
    this.#waiting.delete(tenantId);
    const left = await this.#storage.countRows({ tenantId, traceIds: [...traceIds] });
    if (left.size === 0) return;
    await this.#storage.eraseTraces({ tenantId, traceIds: [...left.keys()] });
  }
}
