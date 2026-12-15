import type { AppendStore } from "@langwatch/eventing";

import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import type { TraceRemovalRecord } from "../rules/trace-removal.rules.ts";

/** AppendStore for both removal map projections: one insert per project in a batch. */
export class TraceRemovalsStore implements AppendStore<TraceRemovalRecord> {
  private constructor(private readonly removals: TraceRemovalRepository) {}

  static create({ removals }: { removals: TraceRemovalRepository }): TraceRemovalsStore {
    return new TraceRemovalsStore(removals);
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
      await this.removals.insertRows({ tenantId, rows });
    }
  }
}
