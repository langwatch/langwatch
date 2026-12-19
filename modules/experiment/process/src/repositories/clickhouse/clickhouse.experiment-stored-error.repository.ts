import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { SECRET_SHAPED_TEXT_RE2 } from "@langwatch/evaluation-contract";

import {
  ExperimentStoredErrorRepository,
  type ExperimentStoredErrorRow,
} from "../experiment-stored-error.repository.ts";

const TABLE_NAME = "experiment_run_items" as const;

const ROW_KEY = "concat(RunId, char(0), ProjectionId)";

const CANDIDATE = `(
  match(ifNull(TargetError, ''), {pattern:String})
  OR (EvaluationStatus = 'error' AND match(ifNull(EvaluationDetails, ''), {pattern:String}))
)`;

type StoredErrorClient = Pick<ClickHouseQueryClient, "query" | "command">;

/** Finds experiment results whose error texts may hold a key, and rewrites their latest version. */
export class ClickHouseExperimentStoredErrorRepository extends ExperimentStoredErrorRepository {
  static create(client: StoredErrorClient): ClickHouseExperimentStoredErrorRepository {
    return new ClickHouseExperimentStoredErrorRepository(client);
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
      // A result of any week may hold a stored error, so the sweep has no time bound.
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
  }): Promise<ExperimentStoredErrorRow[]> {
    const { rows } = await this.client.query<ExperimentStoredErrorRow>({
      tenantId,
      sql: `
        SELECT
          ${ROW_KEY} AS key,
          RunId AS runId,
          ProjectionId AS projectionId,
          toString(toUnixTimestamp64Milli(OccurredAt)) AS version,
          EvaluationStatus AS evaluationStatus,
          TargetError AS targetError,
          EvaluationDetails AS evaluationDetails
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND (RunId, ProjectionId, OccurredAt) IN (
            SELECT RunId, ProjectionId, max(OccurredAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND (RunId, ProjectionId) IN (
                SELECT DISTINCT RunId, ProjectionId
                FROM ${TABLE_NAME}
                WHERE TenantId = {tenantId:String}
                  AND ${ROW_KEY} > {afterKey:String}
                  AND ${CANDIDATE}
                ORDER BY ${ROW_KEY}
                LIMIT {limit:UInt32}
              )
            GROUP BY RunId, ProjectionId
          )
        ORDER BY key
        LIMIT 1 BY key
      `,
      params: { tenantId, afterKey, limit, pattern: SECRET_SHAPED_TEXT_RE2 },
      // A result of any week may hold a stored error, so the sweep has no time bound.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows;
  }

  /** The new version is 1 ms later unless that crosses the row's weekly partition. */
  async rewriteErrorTexts({
    tenantId,
    row,
  }: {
    tenantId: string;
    row: ExperimentStoredErrorRow;
  }): Promise<void> {
    await this.client.command({
      tenantId,
      sql: `
        INSERT INTO ${TABLE_NAME}
        SELECT * REPLACE (
          {targetError:Nullable(String)} AS TargetError,
          {evaluationDetails:Nullable(String)} AS EvaluationDetails,
          if(
            toYearWeek(OccurredAt + toIntervalMillisecond(1)) = toYearWeek(OccurredAt),
            OccurredAt + toIntervalMillisecond(1),
            OccurredAt
          ) AS OccurredAt
        )
        FROM (
          SELECT *
          FROM ${TABLE_NAME}
          WHERE TenantId = {tenantId:String}
            AND RunId = {runId:String}
            AND ProjectionId = {projectionId:String}
            AND toUnixTimestamp64Milli(OccurredAt) = {version:Int64}
          LIMIT 1
        )
      `,
      params: {
        tenantId,
        runId: row.runId,
        projectionId: row.projectionId,
        version: row.version,
        targetError: row.targetError,
        evaluationDetails: row.evaluationDetails,
      },
      // The one row the read named, at the version it was read: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
  }
}
