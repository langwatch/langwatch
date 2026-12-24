import { lwqlPushedReadBackMaxRows } from "../../rules/lwql-pushed-key-map.rules.ts";
import type { LwqlKeyMapInsertRow } from "../langwatch-ql-provisioning.repository.ts";
import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapReadBackLimitError,
  LwqlPushedKeyMapRepository,
} from "../langwatch-ql-pushed-key-map.repository.ts";

/** One table, whatever the database named: the memory tier has one server. */
export class MemoryLwqlPushedKeyMapRepository extends LwqlPushedKeyMapRepository {
  private readonly table: LwqlKeyMapInsertRow[];

  private constructor(seed: readonly LwqlKeyMapInsertRow[]) {
    super();
    this.table = seed.map((row) => ({ ...row }));
  }

  static create({
    rows = [],
  }: {
    rows?: readonly LwqlKeyMapInsertRow[];
  } = {}): MemoryLwqlPushedKeyMapRepository {
    return new MemoryLwqlPushedKeyMapRepository(rows);
  }

  insertRows({ rows }: { rows: readonly LwqlKeyMapInsertRow[]; database: string }): Promise<void> {
    this.table.push(...rows.map((row) => ({ ...row })));
    return Promise.resolve();
  }

  findPresentRows({
    organizationId,
    tenantIds,
  }: {
    organizationId: string;
    tenantIds: readonly string[];
    database: string;
  }): Promise<LwqlKeyMapInsertRow[]> {
    const wanted = new Set(tenantIds);
    const distinct = new Map(
      this.table
        .filter((row) => wanted.has(row.TenantId))
        .map((row) => [`${row.TenantId}\u0000${row.KeyHash}`, { ...row }]),
    );
    if (distinct.size > lwqlPushedReadBackMaxRows({ tenantCount: tenantIds.length })) {
      return Promise.reject(new LwqlPushedKeyMapReadBackLimitError(organizationId));
    }
    return Promise.resolve([...distinct.values()]);
  }

  findForeignTenantIds({
    tenantIds,
    afterTenantId = "",
  }: {
    tenantIds: readonly string[];
    database: string;
    afterTenantId?: string;
  }): Promise<string[]> {
    const own = new Set(tenantIds);
    const foreign = new Set(
      this.table.map((row) => row.TenantId).filter((id) => !own.has(id) && id > afterTenantId),
    );
    const ordered = [...foreign].toSorted((a, b) => (a < b ? -1 : 1));
    return Promise.resolve(ordered.slice(0, LWQL_FOREIGN_TENANT_PAGE_SIZE));
  }

  /** What the table holds now, for a suite to assert on. */
  heldRows(): readonly LwqlKeyMapInsertRow[] {
    return this.table.map((row) => ({ ...row }));
  }

  /** The customer's admin deleting a tenant's rows: something this repository never does. */
  deleteRowsAsCustomerAdmin({ tenantId }: { tenantId: string }): void {
    for (let i = this.table.length - 1; i >= 0; i--) {
      if (this.table[i]?.TenantId === tenantId) this.table.splice(i, 1);
    }
  }
}
