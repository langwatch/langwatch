import type { Projection } from "@langwatch/eventing";
import { BaseMemoryProjectionStore } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { SimulationRunStateRepository } from "../simulation-run-state.repository.ts";

/**
 * The run fold in memory. The listings are what the memory read twins answer from: the live
 * tier reads the same fold back out of `simulation_runs`, the memory tier reads it here.
 */
export class MemorySimulationRunStateRepository<ProjectionType extends Projection = Projection>
  extends BaseMemoryProjectionStore<ProjectionType>
  implements SimulationRunStateRepository<ProjectionType>
{
  static create<
    ProjectionType extends Projection = Projection,
  >(): MemorySimulationRunStateRepository<ProjectionType> {
    return new MemorySimulationRunStateRepository<ProjectionType>();
  }

  private readonly archivedTraces = new Map<string, Set<string>>();
  private readonly deletedTraces = new Map<string, Set<string>>();
  private readonly lastRemovals = new Map<string, number>();

  protected getKey(tenantId: string, aggregateId: string): string {
    return `${tenantId}:${aggregateId}`;
  }

  /** Forgets these runs of the tenant, as a GDPR erase deletes their rows (ADR-217). */
  forgetRuns({
    tenantId,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateIds: readonly string[];
  }): void {
    for (const aggregateId of aggregateIds) this.store.delete(this.getKey(tenantId, aggregateId));
  }

  /** The latest fold of every run the given tenants hold, in the order they were first stored. */
  findForTenants({ tenantIds }: { tenantIds: readonly string[] }): ProjectionType[] {
    const wanted = new Set(tenantIds);
    return [...this.store.values()].filter((projection) => wanted.has(String(projection.tenantId)));
  }

  /**
   * Marks a trace as `trace_removals` does on the live tier, and the read twins follow it: a
   * delete is final, an archive can be restored.
   */
  recordTraceRemoval({
    tenantId,
    traceId,
    state,
    atMs = nowInstant().epochMilliseconds,
  }: {
    tenantId: string;
    traceId: string;
    state: "archived" | "restored" | "deleted";
    atMs?: number;
  }): void {
    const marked = state === "deleted" ? this.deletedTraces : this.archivedTraces;
    const traceIds = marked.get(tenantId) ?? new Set<string>();
    if (state === "restored") traceIds.delete(traceId);
    else traceIds.add(traceId);
    marked.set(tenantId, traceIds);
    this.lastRemovals.set(tenantId, Math.max(atMs, this.lastRemovalAtOf(tenantId)));
  }

  /** The project's last archive, restore or delete, which the freshness probes move with. */
  lastRemovalAtOf(tenantId: string): number {
    return this.lastRemovals.get(tenantId) ?? 0;
  }

  removedTraceIdsOf(tenantId: string): ReadonlySet<string> {
    return new Set([
      ...(this.archivedTraces.get(tenantId) ?? []),
      ...(this.deletedTraces.get(tenantId) ?? []),
    ]);
  }

  /** Every tenant's runs: the install-wide stalled-run sweep has no single tenant to scope to. */
  findAll(): ProjectionType[] {
    return [...this.store.values()];
  }
}
