import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { SECRET_SHAPED_TEXT_RE2 } from "@langwatch/evaluation-contract";

import {
  EvaluationStoredErrorRepository,
  type EvaluationStoredErrorRow,
} from "../evaluation-stored-error.repository.ts";

const TABLE_NAME = "evaluation_runs" as const;

const CANDIDATE = `(
  match(ifNull(Error, ''), {pattern:String})
  OR match(ifNull(ErrorDetails, ''), {pattern:String})
  OR match(ifNull(LastAttemptError, ''), {pattern:String})
  OR (Status = 'error' AND match(ifNull(Details, ''), {pattern:String}))
)`;

type StoredErrorClient = Pick<ClickHouseQueryClient, "query" | "command">;

/** Finds evaluation runs whose error texts may hold a key, and rewrites their latest version. */
export class ClickHouseEvaluationStoredErrorRepository extends EvaluationStoredErrorRepository {
  static create(client: StoredErrorClient): ClickHouseEvaluationStoredErrorRepository {
    return new ClickHouseEvaluationStoredErrorRepository(client);
  }

  private constructor(private readonly client: StoredErrorClient) {
    super();
  }

  async findTenantsWithSecretShapedErrors({
    afterTenantId,
    limit,
  }: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]> {
    const { rows } = await this.client.query<{ tenantId: string }>({
      tenantId: "",
      sql: `
        SELECT DISTINCT TenantId AS tenantId
        FROM ${TABLE_NAME}
        WHERE TenantId > {afterTenantId:String} AND ${CANDIDATE}
        ORDER BY tenantId
        LIMIT {limit:UInt32}
      `,
      params: { afterTenantId, limit, pattern: SECRET_SHAPED_TEXT_RE2 },
      // An install-wide upgrade sweep: it lists the tenants it then walks one at a time.
      SKIP_TENANT_CHECK: true,
      // A run of any week may hold a stored error, so the sweep has no time bound.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map((row) => row.tenantId);
  }

  async findRowsWithSecretShapedErrors({
    tenantId,
    afterKey,
    limit,
  }: {
    tenantId: string;
    afterKey: string;
    limit: number;
  }): Promise<EvaluationStoredErrorRow[]> {
    const { rows } = await this.client.query<EvaluationStoredErrorRow>({
      tenantId,
      sql: `
        SELECT
          EvaluationId AS key,
          toString(toUnixTimestamp64Milli(UpdatedAt)) AS version,
          Status AS status,
          Error AS error,
          ErrorDetails AS errorDetails,
          LastAttemptError AS lastAttemptError,
          Details AS details
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND (EvaluationId, UpdatedAt) IN (
            SELECT EvaluationId, max(UpdatedAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND EvaluationId IN (
                SELECT DISTINCT EvaluationId
                FROM ${TABLE_NAME}
                WHERE TenantId = {tenantId:String}
                  AND EvaluationId > {afterKey:String}
                  AND ${CANDIDATE}
                ORDER BY EvaluationId
                LIMIT {limit:UInt32}
              )
            GROUP BY EvaluationId
          )
        ORDER BY key
        LIMIT 1 BY key
      `,
      params: { tenantId, afterKey, limit, pattern: SECRET_SHAPED_TEXT_RE2 },
      // A run of any week may hold a stored error, so the sweep has no time bound.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows;
  }

  async rewriteErrorTexts({
    tenantId,
    row,
  }: {
    tenantId: string;
    row: EvaluationStoredErrorRow;
  }): Promise<boolean> {
    const { rows: latest } = await this.client.query<{ version: string }>({
      tenantId,
      sql: `
        SELECT toString(toUnixTimestamp64Milli(max(UpdatedAt))) AS version
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {key:String}
      `,
      params: { tenantId, key: row.key },
      // One key's versions: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    if (latest[0]?.version !== row.version) return false;
    await this.client.command({
      tenantId,
      sql: `
        INSERT INTO ${TABLE_NAME}
        SELECT * REPLACE (
          {error:Nullable(String)} AS Error,
          {errorDetails:Nullable(String)} AS ErrorDetails,
          {lastAttemptError:Nullable(String)} AS LastAttemptError,
          {details:Nullable(String)} AS Details,
          UpdatedAt + toIntervalMillisecond(1) AS UpdatedAt
        )
        FROM (
          SELECT *
          FROM ${TABLE_NAME}
          WHERE TenantId = {tenantId:String}
            AND EvaluationId = {key:String}
            AND toUnixTimestamp64Milli(UpdatedAt) = {version:Int64}
          LIMIT 1
        )
      `,
      params: {
        tenantId,
        key: row.key,
        version: row.version,
        error: row.error,
        errorDetails: row.errorDetails,
        lastAttemptError: row.lastAttemptError,
        details: row.details,
      },
      // The one row the read named, at the version it was read: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    const { rows: written } = await this.client.query<{ n: string }>({
      tenantId,
      sql: `
        SELECT count() AS n
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {key:String}
          AND toUnixTimestamp64Milli(UpdatedAt) = {next:Int64}
      `,
      params: { tenantId, key: row.key, next: String(BigInt(row.version) + 1n) },
      // One key's versions: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return Number(written[0]?.n ?? 0) > 0;
  }
}
