import {
  ClickHouseNotConfiguredError,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";
import { SECRET_SHAPED_TEXT_RE2, type StoredErrorRewrite } from "@langwatch/evaluation-contract";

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

export interface StoredErrorClickHouseOptions {
  client: StoredErrorClient;
  /** Organizations on a private ClickHouse: the sweep lists their tenants there too. */
  privateOrganizations?: () => readonly string[];
}

/** Finds evaluation runs whose error texts may hold a key, and rewrites their latest version. */
export class ClickHouseEvaluationStoredErrorRepository extends EvaluationStoredErrorRepository {
  static create({
    client,
    privateOrganizations,
  }: StoredErrorClickHouseOptions): ClickHouseEvaluationStoredErrorRepository {
    return new ClickHouseEvaluationStoredErrorRepository(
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
          arrayFilter(t -> t != '', [ifNull(TraceId, '')]) AS traceIds,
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
    signal,
  }: {
    tenantId: string;
    row: EvaluationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    const { rows: latest } = await this.client.query<{ version: string }>({
      tenantId,
      signal,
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
    if (latest[0]?.version !== row.version) return "replaced";
    signal.throwIfAborted();
    await this.client.command({
      tenantId,
      signal,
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
    const { rows: written } = await this.client.query<{ n: string; latest: string }>({
      tenantId,
      signal,
      sql: `
        SELECT
          countIf(
            toUnixTimestamp64Milli(UpdatedAt) = {next:Int64}
            AND isNull(Error) = isNull({error:Nullable(String)})
            AND ifNull(Error, '') = ifNull({error:Nullable(String)}, '')
            AND isNull(ErrorDetails) = isNull({errorDetails:Nullable(String)})
            AND ifNull(ErrorDetails, '') = ifNull({errorDetails:Nullable(String)}, '')
            AND isNull(LastAttemptError) = isNull({lastAttemptError:Nullable(String)})
            AND ifNull(LastAttemptError, '') = ifNull({lastAttemptError:Nullable(String)}, '')
            AND isNull(Details) = isNull({details:Nullable(String)})
            AND ifNull(Details, '') = ifNull({details:Nullable(String)}, '')
          ) AS n,
          toString(max(toUnixTimestamp64Milli(UpdatedAt))) AS latest
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {key:String}
      `,
      // The copy this call wrote: a newer version and the texts it carries.
      params: {
        tenantId,
        key: row.key,
        next: String(BigInt(row.version) + 1n),
        error: row.error,
        errorDetails: row.errorDetails,
        lastAttemptError: row.lastAttemptError,
        details: row.details,
      },
      // One key's versions: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    // A writer that put a newer version meanwhile can carry the old text: read that one again.
    const next = String(BigInt(row.version) + 1n);
    return Number(written[0]?.n ?? 0) > 0 && written[0]?.latest === next ? "written" : "replaced";
  }

  async eraseRows({
    tenantId,
    rows,
  }: {
    tenantId: string;
    rows: EvaluationStoredErrorRow[];
  }): Promise<void> {
    const params = { tenantId, traceIds: [...new Set(rows.flatMap((row) => row.traceIds))] };
    for (const table of ["evaluation_runs", "evaluation_runs_by_trace_id_index"]) {
      await this.client.command({
        tenantId,
        table,
        kind: "write",
        sql: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
        params,
        settings: { mutations_sync: 2 },
      });
    }
  }
}
