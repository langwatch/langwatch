import { generate } from "@langwatch/ksuid";

import { lwqlPushedReadBackMaxRows } from "../../rules/lwql-pushed-key-map.rules.ts";
import type {
  ClickHouseAdminStatements,
  LwqlKeyMapInsertRow,
} from "../langwatch-ql-provisioning.repository.ts";
import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapReadBackLimitError,
  LwqlPushedKeyMapRepository,
} from "../langwatch-ql-pushed-key-map.repository.ts";

/** A local table on a pushed server, under the name the PostgreSQL-engine one has elsewhere. */
const PUSHED_KEY_MAP_TABLE = "lwql_project_keys";

/**
 * Reads and writes the pushed key map over the route admin's statements. Tenant ids travel only as
 * bound array parameters, and no statement here deletes.
 */
export class LwqlPushedKeyMapClickHouseRepository extends LwqlPushedKeyMapRepository {
  private constructor(private readonly statements: ClickHouseAdminStatements) {
    super();
  }

  static create({
    statements,
  }: {
    statements: ClickHouseAdminStatements;
  }): LwqlPushedKeyMapClickHouseRepository {
    return new LwqlPushedKeyMapClickHouseRepository(statements);
  }

  async insertRows({
    rows,
    database,
  }: {
    rows: readonly LwqlKeyMapInsertRow[];
    database: string;
  }): Promise<void> {
    if (rows.length === 0) return;
    await this.statements.insert({
      table: `${database}.${PUSHED_KEY_MAP_TABLE}`,
      rows: rows.map((row) => ({ KeyHash: row.KeyHash, TenantId: row.TenantId })),
      settings: { async_insert: 0, insert_deduplication_token: generate("analytics").toString() },
    });
  }

  async findPresentRows({
    organizationId,
    tenantIds,
    database,
  }: {
    organizationId: string;
    tenantIds: readonly string[];
    database: string;
  }): Promise<LwqlKeyMapInsertRow[]> {
    const maxRows = lwqlPushedReadBackMaxRows({ tenantCount: tenantIds.length });
    const found = await this.statements.rows(
      `SELECT DISTINCT TenantId, KeyHash FROM ${database}.${PUSHED_KEY_MAP_TABLE} ` +
        "WHERE TenantId IN {tenantIds:Array(String)} LIMIT {limit:UInt64}",
      { tenantIds, limit: maxRows + 1 },
    );
    if (found.length > maxRows) throw new LwqlPushedKeyMapReadBackLimitError(organizationId);
    return found.flatMap((row) =>
      typeof row.TenantId === "string" && typeof row.KeyHash === "string"
        ? [{ TenantId: row.TenantId, KeyHash: row.KeyHash }]
        : [],
    );
  }

  async findForeignTenantIds({
    tenantIds,
    database,
    afterTenantId = "",
  }: {
    tenantIds: readonly string[];
    database: string;
    afterTenantId?: string;
  }): Promise<string[]> {
    const found = await this.readAcrossTenants({
      // Finds other tenants' rows on the customer's server, so it cannot be tenant-scoped.
      SKIP_TENANT_CHECK: true,
      sql:
        `SELECT DISTINCT TenantId FROM ${database}.${PUSHED_KEY_MAP_TABLE} ` +
        "WHERE TenantId NOT IN {tenantIds:Array(String)} AND TenantId > {afterTenantId:String} " +
        "ORDER BY TenantId LIMIT {limit:UInt64}",
      params: { tenantIds, afterTenantId, limit: LWQL_FOREIGN_TENANT_PAGE_SIZE },
    });
    return found.flatMap((row) => (typeof row.TenantId === "string" ? [row.TenantId] : []));
  }

  /** Finding other tenants' rows is the point of this read, so it declares itself unscoped. */
  private readAcrossTenants({
    sql,
    params,
  }: {
    SKIP_TENANT_CHECK: true;
    sql: string;
    params: Record<string, unknown>;
  }): Promise<Record<string, unknown>[]> {
    return this.statements.rows(sql, params);
  }
}
