import {
  ClickHouseNotConfiguredError,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";
import {
  SECRET_SHAPED_TEXT_RE2,
  type StoredErrorPage,
  type StoredErrorRewrite,
  type StoredErrorRow,
} from "@langwatch/evaluation-contract";
import type { StoredErrorVersion } from "@langwatch/evaluation-contract/stored-error-leftovers";

import {
  SimulationStoredErrorRepository,
  type SimulationStoredErrorRow,
} from "../simulation-stored-error.repository.ts";

const TABLE_NAME = "simulation_runs" as const;

/**
 * One week's rows: the table's partition key, so a read opens that partition alone. The cold-scan
 * check does not know the expression as a time bound, so these reads skip it.
 */
const IN_WEEK = "toYearWeek(StartedAt) = {week:UInt32}";

/** A second thread would read ahead past the page's last key. */
const IN_ORDER_SETTINGS = { optimize_read_in_order: 1, max_threads: 1 };

/** The table's retention rule: true once ClickHouse may delete the row. */
const PAST_RETENTION =
  "_retention_days > 0 AND toDateTime(StartedAt) + toIntervalDay(_retention_days) <= now()";

const CANDIDATE = `(
  match(ifNull(Error, ''), {pattern:String})
  OR match(ifNull(Reasoning, ''), {pattern:String})
  OR arrayExists(
    (status, details) -> status = 'error' AND match(details, {pattern:String}),
    \`Evaluations.Status\`,
    \`Evaluations.Details\`
  )
)`;

type StoredErrorClient = Pick<ClickHouseQueryClient, "query" | "command" | "insert" | "mutate">;

/** The error texts a rewrite writes, as read back from the newest version. */
type StoredTexts = Pick<SimulationStoredErrorRow, "error" | "reasoning" | "evaluationDetails">;

const isSameText = (stored: unknown, written: unknown): boolean =>
  JSON.stringify(stored) === JSON.stringify(written);

export interface StoredErrorClickHouseOptions {
  client: StoredErrorClient;
  /** Organizations on a private ClickHouse: the sweep lists their tenants there too. */
  privateOrganizations?: () => readonly string[];
}

/** Finds simulation runs whose error texts may hold a key, and rewrites their latest version. */
export class ClickHouseSimulationStoredErrorRepository extends SimulationStoredErrorRepository {
  static create({
    client,
    privateOrganizations,
  }: StoredErrorClickHouseOptions): ClickHouseSimulationStoredErrorRepository {
    return new ClickHouseSimulationStoredErrorRepository(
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

  /** Reads the partition column alone, once per tenant: the pages then open one week each. */
  async findWeeks({
    tenantId,
    afterWeek,
  }: {
    tenantId: string;
    afterWeek: number;
  }): Promise<number[]> {
    const { rows } = await this.client.query<{ week: number }>({
      tenantId,
      sql: `
        SELECT DISTINCT toYearWeek(StartedAt) AS week
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND toYearWeek(StartedAt) > {afterWeek:UInt32}
        ORDER BY week
      `,
      params: { tenantId, afterWeek },
      // It lists the weeks a sweep of every week walks: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map((row) => row.week);
  }

  async findRowsWithSecretShapedErrors({
    tenantId,
    week,
    afterKey,
    limit,
  }: {
    tenantId: string;
    week: number;
    afterKey: string;
    limit: number;
  }): Promise<StoredErrorPage<SimulationStoredErrorRow>> {
    const keys = await this.findCandidateKeys({ tenantId, week, afterKey, limit });
    if (keys.length === 0) return { rows: [], nextKey: null };
    const rows = await this.findNewestRows({ tenantId, week, keys });
    return { rows, nextKey: keys.length < limit ? null : keys.at(-1)! };
  }

  async findNewestRows({
    tenantId,
    week,
    keys,
  }: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<SimulationStoredErrorRow[]> {
    const { rows } = await this.client.query<SimulationStoredErrorRow>({
      tenantId,
      sql: `
        SELECT
          ScenarioRunId AS key,
          toString(toUnixTimestamp64Milli(UpdatedAt)) AS version,
          arrayDistinct(arrayFilter(t -> t != '', arrayConcat(TraceIds, \`Messages.TraceId\`))) AS traceIds,
          Status AS status,
          Error AS error,
          Reasoning AS reasoning,
          \`Evaluations.Status\` AS evaluationStatuses,
          \`Evaluations.Details\` AS evaluationDetails
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND ScenarioRunId IN {keys:Array(String)}
          AND (ScenarioRunId, UpdatedAt) IN (
            SELECT ScenarioRunId, max(UpdatedAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND ${IN_WEEK}
              AND ScenarioRunId IN {keys:Array(String)}
            GROUP BY ScenarioRunId
          )
        ORDER BY key
        LIMIT 1 BY key
      `,
      params: { tenantId, week, keys: [...new Set(keys)] },
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows;
  }

  /**
   * The next keys with a version that may hold a key-shaped text, a key once per such version.
   * Read in the table's sort order on one thread, so it stops at the `limit`th.
   */
  private async findCandidateKeys({
    tenantId,
    week,
    afterKey,
    limit,
  }: {
    tenantId: string;
    week: number;
    afterKey: string;
    limit: number;
  }): Promise<string[]> {
    const { rows } = await this.client.query<{ key: string }>({
      tenantId,
      sql: `
        SELECT ScenarioRunId AS key
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND ScenarioRunId > {afterKey:String}
          AND ${CANDIDATE}
        ORDER BY ScenarioRunId
        LIMIT {limit:UInt32}
      `,
      params: { tenantId, week, afterKey, limit, pattern: SECRET_SHAPED_TEXT_RE2 },
      settings: IN_ORDER_SETTINGS,
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map((row) => row.key);
  }

  /**
   * The new version is 1 ms later in the row's own week. A row another week holds at that very
   * version is left as it is: the two would tie, and a reader could take the older one.
   */
  async rewriteErrorTexts({
    tenantId,
    week,
    row,
    signal,
  }: {
    tenantId: string;
    week: number;
    row: SimulationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    const { rows: latest } = await this.client.query<{ version: string; tied: number }>({
      tenantId,
      signal,
      sql: `
        SELECT
          toString(toUnixTimestamp64Milli(maxIf(UpdatedAt, ${IN_WEEK}))) AS version,
          countIf(
            NOT ${IN_WEEK} AND toUnixTimestamp64Milli(UpdatedAt) = {version:Int64} + 1
          ) > 0 AS tied
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ScenarioRunId = {key:String}
      `,
      params: { tenantId, week, key: row.key, version: row.version },
      // One key's versions, in every week it is stored in: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    if (latest[0]?.version !== row.version) return "replaced";
    if (latest[0]?.tied !== 0) return "kept";
    signal.throwIfAborted();
    // The copy goes as an insert body: an error text can outgrow a statement's URL parameters.
    const { rows: copies } = await this.client.query<Record<string, unknown>>({
      tenantId,
      signal,
      sql: `
        SELECT * REPLACE (UpdatedAt + toIntervalMillisecond(1) AS UpdatedAt)
        FROM (
          SELECT *
          FROM ${TABLE_NAME}
          WHERE TenantId = {tenantId:String}
            AND ${IN_WEEK}
            AND ScenarioRunId = {key:String}
            AND toUnixTimestamp64Milli(UpdatedAt) = {version:Int64}
          LIMIT 1
        )
      `,
      params: { tenantId, week, key: row.key, version: row.version },
      // 64-bit integers and decimals as strings: a JavaScript number would round them.
      settings: {
        output_format_json_quote_64bit_integers: 1,
        output_format_json_quote_decimals: 1,
      },
      SKIP_COLD_SCAN_CHECK: true,
    });
    const copy = copies[0];
    if (copy === undefined) return "replaced";
    signal.throwIfAborted();
    await this.client.insert({
      tenantId,
      signal,
      table: TABLE_NAME,
      rows: [
        {
          ...copy,
          Error: row.error,
          Reasoning: row.reasoning,
          "Evaluations.Details": row.evaluationDetails,
        },
      ],
      // Written before the read back below, which looks for it.
      settings: { async_insert: 0 },
    });
    const { rows: newest } = await this.client.query<
      StoredTexts & { version: string; pastRetention: number }
    >({
      tenantId,
      signal,
      sql: `
        SELECT
          toString(toUnixTimestamp64Milli(UpdatedAt)) AS version,
          ${PAST_RETENTION} AS pastRetention,
          Error AS error,
          Reasoning AS reasoning,
          \`Evaluations.Details\` AS evaluationDetails
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND ScenarioRunId = {key:String}
          AND UpdatedAt = (
            SELECT max(UpdatedAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND ${IN_WEEK}
              AND ScenarioRunId = {key:String}
          )
      `,
      params: { tenantId, week, key: row.key },
      SKIP_COLD_SCAN_CHECK: true,
    });
    // A writer that put a newer version meanwhile can carry the old text: read that one again.
    const next = String(BigInt(row.version) + 1n);
    const isOwnCopy = (stored: (typeof newest)[number]): boolean =>
      stored.version === next &&
      isSameText(stored.error, row.error) &&
      isSameText(stored.reasoning, row.reasoning) &&
      isSameText(stored.evaluationDetails, row.evaluationDetails);
    // ClickHouse drops a copy past its retention soon after it is stored, and the row read is the
    // newest again until the table's next retention merge. So the copy does not count as written.
    const isExpired =
      newest.length > 0 &&
      newest.every(
        (stored) =>
          stored.pastRetention === 1 && (stored.version === row.version || isOwnCopy(stored)),
      );
    if (isExpired) return "kept";
    return newest.some(isOwnCopy) ? "written" : "replaced";
  }

  async findVersions({
    tenantId,
    keys,
  }: {
    tenantId: string;
    keys: readonly string[];
  }): Promise<StoredErrorVersion[]> {
    const { rows } = await this.client.query<
      Pick<StoredErrorVersion, "key" | "week" | "version"> & {
        pastRetention: number;
        weekEdge: number;
      }
    >({
      tenantId,
      sql: `
        SELECT
          ScenarioRunId AS key,
          toYearWeek(StartedAt) AS week,
          toString(toUnixTimestamp64Milli(UpdatedAt)) AS version,
          ${PAST_RETENTION} AS pastRetention,
          false AS weekEdge
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ScenarioRunId IN {keys:Array(String)}
      `,
      params: { tenantId, keys },
      // The named rows' versions, in every week they are stored in: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map(({ pastRetention, weekEdge, ...version }) => ({
      ...version,
      isPastRetention: Number(pastRetention) === 1,
      isWeekEdge: Boolean(weekEdge),
    }));
  }

  /** The time is a parameter: a replicated table refuses a delete that asks for now(). */
  async deleteExpiredRows({
    tenantId,
    week,
    versions,
    nowSeconds,
  }: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
    nowSeconds: number;
  }): Promise<void> {
    const keys = [...new Set(versions.map(({ key }) => key))];
    await this.client.mutate({
      mutations: [
        {
          tenantId,
          table: TABLE_NAME,
          change: "DELETE",
          where: `
            TenantId = {tenantId:String}
              AND ${IN_WEEK}
              AND ScenarioRunId IN {keys:Array(String)}
              AND concat(ScenarioRunId, '\\n', toString(toUnixTimestamp64Milli(UpdatedAt)))
                IN {versions:Array(String)}
              AND _retention_days > 0
              AND toDateTime(StartedAt) + toIntervalDay(_retention_days) <= toDateTime({nowSeconds:UInt32})
          `,
          params: {
            tenantId,
            week: String(week),
            nowSeconds: String(nowSeconds),
            keys,
            versions: versions.map(({ key, version }) => `${key}\n${version}`),
          },
        },
      ],
    });
  }

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    const params = { tenantId, runIds: rows.map((row) => row.key) };
    for (const table of ["simulation_runs_id_index", "simulation_runs"]) {
      await this.client.command({
        tenantId,
        table,
        kind: "write",
        sql: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String} AND ScenarioRunId IN {runIds:Array(String)}`,
        params,
        settings: { mutations_sync: 2 },
      });
    }
  }
}
