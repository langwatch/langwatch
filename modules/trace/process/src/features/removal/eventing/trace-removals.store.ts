import type { AppendStore } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import type { TraceRemovalRecord } from "../rules/trace-removal.rules.ts";

/**
 * AppendStore for both removal map projections: one insert per project in a batch. A 'deleted' row
 * is versioned by when it is written, which its trace's erase waits on (ADR-217 §9.15).
 */
export class TraceRemovalsStore implements AppendStore<TraceRemovalRecord> {
  private constructor(
    private readonly removals: TraceRemovalRepository,
    private readonly now: () => number,
  ) {}

  static create({
    removals,
    now = () => nowInstant().epochMilliseconds,
  }: {
    removals: TraceRemovalRepository;
    now?: () => number;
  }): TraceRemovalsStore {
    return new TraceRemovalsStore(removals, now);
  }

  async append(record: TraceRemovalRecord): Promise<void> {
    await this.bulkAppend([record]);
  }

  async bulkAppend(records: TraceRemovalRecord[]): Promise<void> {
    const byTenant = new Map<string, TraceRemovalRecord["rows"]>();
    for (const record of records) {
      const rows = byTenant.get(record.tenantId) ?? [];
      rows.push(...record.rows.filter((row) => row.tenantId === record.tenantId));
      byTenant.set(record.tenantId, rows);
    }
    for (const [tenantId, rows] of byTenant) {
      const updatedAt = this.now();
      await this.removals.insertRows({
        tenantId,
        rows: rows.map((row) => (row.state === "deleted" ? { ...row, updatedAt } : row)),
      });
    }
  }
}
