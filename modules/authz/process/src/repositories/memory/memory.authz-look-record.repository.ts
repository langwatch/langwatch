import { type Instant, Temporal } from "@langwatch/time";

import type { AuthzAuditRow } from "../authz-audit-trail.repository.ts";
import { AuthzLookRecordRepository } from "../authz-look-record.repository.ts";
import type { AuthzMemoryStore } from "./authz-memory.store.ts";

/** Checks and inserts with nothing awaited in between, so no other caller comes in the middle. */
export class MemoryAuthzLookRecordRepository extends AuthzLookRecordRepository {
  static create(options: { memory: AuthzMemoryStore }): MemoryAuthzLookRecordRepository {
    return new MemoryAuthzLookRecordRepository(options.memory);
  }

  private constructor(private readonly memory: AuthzMemoryStore) {
    super();
  }

  async insertOnce({
    row,
    ids,
    since,
  }: {
    key: string;
    row: AuthzAuditRow;
    ids: readonly string[];
    since: Instant;
  }): Promise<Instant> {
    const standing = this.memory.auditLogs.find(
      (stored) =>
        stored.organizationId === row.organizationId &&
        ids.includes(stored.id) &&
        Temporal.Instant.compare(stored.createdAt, since) > 0,
    );
    if (standing) return standing.createdAt;
    this.memory.auditLogs.push({ ...row, metadata: structuredClone(row.metadata) });
    return row.createdAt;
  }
}
