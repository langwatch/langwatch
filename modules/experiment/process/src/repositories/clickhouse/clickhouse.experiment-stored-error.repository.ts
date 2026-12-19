import {
  ClickHouseNotConfiguredError,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";
import { SECRET_SHAPED_TEXT_RE2, type StoredErrorRewrite } from "@langwatch/evaluation-contract";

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

export interface StoredErrorClickHouseOptions {
  client: StoredErrorClient;
  /** Organizations on a private ClickHouse: the sweep lists their tenants there too. */
  privateOrganizations?: () => readonly string[];
}

/** Finds experiment results whose error texts may hold a key, and rewrites their latest version. */
export class ClickHouseExperimentStoredErrorRepository extends ExperimentStoredErrorRepository {
  static create({
    client,
    privateOrganizations,
  }: StoredErrorClickHouseOptions): ClickHouseExperimentStoredErrorRepository {
    return new ClickHouseExperimentStoredErrorRepository(
      client,
      privateOrganizations ?? (() => []),
    );
  }

  private constructor(
    private readonly client: StoredErrorClient,
    private readonly privateOrganizations: () => readonly string[],
  ) {
    super();
  }

  async findTenantsWithSecretShapedErrors({
    afterTenantId,
    limit,
  }: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]> {
    const placements = [undefined, ...this.privateOrganizations()];
    const found = await Promise.all(
      placements.map((organizationId) =>
        this.findTenantsOn({ afterTenantId, limit, organizationId }).catch((error: unknown) => {
          // An install where every tenant is private has no shared instance to list.
          if (organizationId === undefined && error instanceof ClickHouseNotConfiguredError) {
            return [];
          }
          throw error;
        }),
      ),
    );
    return [...new Set(found.flat())].toSorted().slice(0, limit);
  }

  private async findTenantsOn({
    afterTenantId,
    limit,
    organizationId,
  }: {
    afterTenantId: string;
    limit: number;
    organizationId: string | undefined;
  }): Promise<string[]> {
    const { rows } = await this.client.query<{ tenantId: string }>({
      tenantId: "",
      ...(organizationId === undefined ? {} : { organizationId }),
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

  async rewriteErrorTexts({
    tenantId,
    row,
    signal,
  }: {
    tenantId: string;
    row: ExperimentStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    const { rows: latest } = await this.client.query<{ version: string }>({
      tenantId,
      sql: `
        SELECT toString(toUnixTimestamp64Milli(max(OccurredAt))) AS version
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND RunId = {runId:String}
          AND ProjectionId = {projectionId:String}
      `,
      params: { tenantId, runId: row.runId, projectionId: row.projectionId },
      // One key's versions: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    if (latest[0]?.version !== row.version) return "replaced";
    signal.throwIfAborted();
    // In place, under the same mutation queue an erasure's DELETE runs in: an erased row
    // is never written back, and no second version of the row is made.
    await this.client.command({
      tenantId,
      table: TABLE_NAME,
      kind: "write",
      sql:
        `ALTER TABLE ${TABLE_NAME} UPDATE TargetError = {targetError:Nullable(String)}, EvaluationDetails = {evaluationDetails:Nullable(String)} ` +
        `WHERE TenantId = {tenantId:String} AND RunId = {runId:String} AND ProjectionId = {projectionId:String} AND toUnixTimestamp64Milli(OccurredAt) = {version:Int64}`,
      params: {
        tenantId,
        runId: row.runId,
        projectionId: row.projectionId,
        version: row.version,
        targetError: row.targetError,
        evaluationDetails: row.evaluationDetails,
      },
      settings: { mutations_sync: 2 },
    });
    const { rows: written } = await this.client.query<{ n: string }>({
      tenantId,
      sql: `
        SELECT count() AS n
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND RunId = {runId:String}
          AND ProjectionId = {projectionId:String}
          AND toUnixTimestamp64Milli(OccurredAt) = {version:Int64}
          AND isNull(TargetError) = isNull({targetError:Nullable(String)})
          AND ifNull(TargetError, '') = ifNull({targetError:Nullable(String)}, '')
          AND isNull(EvaluationDetails) = isNull({evaluationDetails:Nullable(String)})
          AND ifNull(EvaluationDetails, '') = ifNull({evaluationDetails:Nullable(String)}, '')
      `,
      // The row this call updated, holding the texts it wrote.
      params: {
        tenantId,
        runId: row.runId,
        projectionId: row.projectionId,
        version: row.version,
        targetError: row.targetError,
        evaluationDetails: row.evaluationDetails,
      },
      // One key's versions: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return Number(written[0]?.n ?? 0) > 0 ? "written" : "replaced";
  }
}
