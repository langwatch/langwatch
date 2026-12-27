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

import { COMPARISON_INPUT_FIELDS } from "../../rules/experiment-run-erasure.rules.ts";
import {
  ExperimentStoredErrorRepository,
  type ExperimentStoredErrorRow,
} from "../experiment-stored-error.repository.ts";

const TABLE_NAME = "experiment_run_items" as const;

/** Joined by a newline, never a NUL separator, which a jsonb checkpoint refuses. */
const ROW_KEY = "concat(RunId, '\\n', ProjectionId)";

/** The two halves of a row key; a projection id is a generated id, so it holds no newline. */
function splitRowKey(key: string): { runId: string; projectionId: string } {
  const at = key.lastIndexOf("\n");
  return { runId: key.slice(0, Math.max(at, 0)), projectionId: key.slice(at + 1) };
}

/** A key's parts as well: the table is sorted by them, so a read by key skips the other rows. */
const keyParams = (keys: readonly string[]) => ({
  keys: [...keys],
  runIds: [...new Set(keys.map((key) => splitRowKey(key).runId))],
  projectionIds: [...new Set(keys.map((key) => splitRowKey(key).projectionId))],
});

/**
 * One week's rows: the table's partition key, so a read opens that partition alone. The cold-scan
 * check does not know the expression as a time bound, so these reads skip it.
 */
const IN_WEEK = "toYearWeek(OccurredAt) = {week:UInt32}";

/** A second thread would read ahead past the page's last key. */
const IN_ORDER_SETTINGS = { optimize_read_in_order: 1, max_threads: 1 };

/** A dataset row of a run, as the trace erasure keys a verdict's cell. */
const CELL_ROW_KEY = "concat(ExperimentId, '\\n', RunId, '\\n', toString(RowIndex))";

/** The table's retention rule: true once ClickHouse may delete the row. */
const PAST_RETENTION =
  "_retention_days > 0 AND toDateTime(OccurredAt) + toIntervalDay(_retention_days) <= now()";

const CANDIDATE = `(
  match(ifNull(TargetError, ''), {pattern:String})
  OR (EvaluationStatus = 'error' AND match(ifNull(EvaluationDetails, ''), {pattern:String}))
)`;

type StoredErrorClient = Pick<ClickHouseQueryClient, "query" | "command" | "insert" | "mutate">;

/** The error texts a rewrite writes, as read back from the newest version. */
type StoredTexts = Pick<ExperimentStoredErrorRow, "targetError" | "evaluationDetails">;

const isSameText = (stored: unknown, written: unknown): boolean =>
  JSON.stringify(stored) === JSON.stringify(written);

/** A stored result as read, with the cell a verdict belongs to: its trace is its target's. */
type ResultRead = ExperimentStoredErrorRow & {
  rowKey: string;
  targetId: string;
  /** A comparison verdict judges every target of its dataset row. */
  comparesTargets: number;
};

/** The traces of each verdict's cell, as the trace erasure finds them (`eraseVerdicts`). */
function withVerdictTraces({
  reads,
  targets,
}: {
  reads: readonly ResultRead[];
  targets: readonly { rowKey: string; targetId: string; traceId: string }[];
}): ExperimentStoredErrorRow[] {
  return reads.map(({ rowKey, targetId, comparesTargets, ...row }) => {
    if (row.traceIds.length > 0) return row;
    const traceIds = targets
      .filter((t) => t.rowKey === rowKey && (comparesTargets === 1 || t.targetId === targetId))
      .map((t) => t.traceId);
    return { ...row, traceIds: [...new Set(traceIds)] };
  });
}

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
        SELECT DISTINCT toYearWeek(OccurredAt) AS week
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND toYearWeek(OccurredAt) > {afterWeek:UInt32}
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
  }): Promise<StoredErrorPage<ExperimentStoredErrorRow>> {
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
  }): Promise<ExperimentStoredErrorRow[]> {
    const { rows } = await this.client.query<ResultRead>({
      tenantId,
      sql: `
        SELECT
          ${ROW_KEY} AS key,
          RunId AS runId,
          ProjectionId AS projectionId,
          toString(toUnixTimestamp64Milli(OccurredAt)) AS version,
          arrayFilter(t -> t != '', [ifNull(TraceId, '')]) AS traceIds,
          ${CELL_ROW_KEY} AS rowKey,
          TargetId AS targetId,
          arrayExists(
            field -> JSONHas(ifNull(EvaluationInputs, ''), field),
            {comparisonFields:Array(String)}
          ) AS comparesTargets,
          EvaluationStatus AS evaluationStatus,
          TargetError AS targetError,
          EvaluationDetails AS evaluationDetails
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND RunId IN {runIds:Array(String)}
          AND ProjectionId IN {projectionIds:Array(String)}
          AND ${ROW_KEY} IN {keys:Array(String)}
          AND (RunId, ProjectionId, OccurredAt) IN (
            SELECT RunId, ProjectionId, max(OccurredAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND ${IN_WEEK}
              AND RunId IN {runIds:Array(String)}
              AND ProjectionId IN {projectionIds:Array(String)}
            GROUP BY RunId, ProjectionId
          )
        ORDER BY RunId, ProjectionId
        LIMIT 1 BY RunId, ProjectionId
      `,
      params: {
        tenantId,
        week,
        ...keyParams(keys),
        comparisonFields: [...COMPARISON_INPUT_FIELDS],
      },
      SKIP_COLD_SCAN_CHECK: true,
    });
    return this.withTraces({ tenantId, rows });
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
    const { runId, projectionId } = splitRowKey(afterKey);
    const { rows } = await this.client.query<{ key: string }>({
      tenantId,
      sql: `
        SELECT ${ROW_KEY} AS key
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND RunId >= {runId:String}
          AND (RunId > {runId:String} OR ProjectionId > {projectionId:String})
          AND ${CANDIDATE}
        ORDER BY RunId, ProjectionId
        LIMIT {limit:UInt32}
      `,
      params: { tenantId, week, runId, projectionId, limit, pattern: SECRET_SHAPED_TEXT_RE2 },
      settings: IN_ORDER_SETTINGS,
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map((row) => row.key);
  }

  /** The rows with each verdict's traces, those of its cell's targets, from any week. */
  private async withTraces({
    tenantId,
    rows,
  }: {
    tenantId: string;
    rows: ResultRead[];
  }): Promise<ExperimentStoredErrorRow[]> {
    const verdictRows = [
      ...new Set(rows.filter((row) => row.traceIds.length === 0).map((row) => row.rowKey)),
    ];
    if (verdictRows.length === 0) return withVerdictTraces({ reads: rows, targets: [] });
    const { rows: targets } = await this.client.query<{
      rowKey: string;
      targetId: string;
      traceId: string;
    }>({
      tenantId,
      sql: `
        SELECT DISTINCT ${CELL_ROW_KEY} AS rowKey, TargetId AS targetId, TraceId AS traceId
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND RunId IN {runIds:Array(String)}
          AND ${CELL_ROW_KEY} IN {rowKeys:Array(String)}
          AND ifNull(TraceId, '') != ''
      `,
      params: {
        tenantId,
        runIds: [...new Set(rows.map((row) => row.runId))],
        rowKeys: verdictRows,
      },
      // The dataset rows the page names: no time bound applies.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return withVerdictTraces({ reads: rows, targets });
  }

  /**
   * The new version is 1 ms later, in the row's own week. A row on its week's last millisecond is
   * left as it is: a copy in that week could not outrank it, and one in the next would never
   * replace it.
   */
  async rewriteErrorTexts({
    tenantId,
    week,
    row,
    signal,
  }: {
    tenantId: string;
    week: number;
    row: ExperimentStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    const { rows: latest } = await this.client.query<{ version: string; inWeek: number }>({
      tenantId,
      signal,
      sql: `
        SELECT toString(toUnixTimestamp64Milli(max(OccurredAt))) AS version,
          toYearWeek(max(OccurredAt) + toIntervalMillisecond(1)) = toYearWeek(max(OccurredAt))
            AS inWeek
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND RunId = {runId:String}
          AND ProjectionId = {projectionId:String}
      `,
      params: { tenantId, week, runId: row.runId, projectionId: row.projectionId },
      SKIP_COLD_SCAN_CHECK: true,
    });
    if (latest[0]?.version !== row.version) return "replaced";
    signal.throwIfAborted();
    if (latest[0]?.inWeek !== 1) return "kept";
    // The copy goes as an insert body: an error text can outgrow a statement's URL parameters.
    const { rows: copies } = await this.client.query<Record<string, unknown>>({
      tenantId,
      signal,
      sql: `
        SELECT * REPLACE (OccurredAt + toIntervalMillisecond(1) AS OccurredAt)
        FROM (
          SELECT *
          FROM ${TABLE_NAME}
          WHERE TenantId = {tenantId:String}
            AND ${IN_WEEK}
            AND RunId = {runId:String}
            AND ProjectionId = {projectionId:String}
            AND toUnixTimestamp64Milli(OccurredAt) = {version:Int64}
          LIMIT 1
        )
      `,
      params: {
        tenantId,
        week,
        runId: row.runId,
        projectionId: row.projectionId,
        version: row.version,
      },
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
          TargetError: row.targetError,
          EvaluationDetails: row.evaluationDetails,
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
          toString(toUnixTimestamp64Milli(OccurredAt)) AS version,
          ${PAST_RETENTION} AS pastRetention,
          TargetError AS targetError,
          EvaluationDetails AS evaluationDetails
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND ${IN_WEEK}
          AND RunId = {runId:String}
          AND ProjectionId = {projectionId:String}
          AND OccurredAt = (
            SELECT max(OccurredAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND ${IN_WEEK}
              AND RunId = {runId:String}
              AND ProjectionId = {projectionId:String}
          )
      `,
      params: { tenantId, week, runId: row.runId, projectionId: row.projectionId },
      SKIP_COLD_SCAN_CHECK: true,
    });
    // A writer that put a newer version meanwhile can carry the old text: read that one again.
    const next = String(BigInt(row.version) + 1n);
    const isOwnCopy = (stored: (typeof newest)[number]): boolean =>
      stored.version === next &&
      isSameText(stored.targetError, row.targetError) &&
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
          ${ROW_KEY} AS key,
          toYearWeek(OccurredAt) AS week,
          toString(toUnixTimestamp64Milli(OccurredAt)) AS version,
          ${PAST_RETENTION} AS pastRetention,
          toYearWeek(OccurredAt + toIntervalMillisecond(1)) != toYearWeek(OccurredAt) AS weekEdge
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND RunId IN {runIds:Array(String)}
          AND ProjectionId IN {projectionIds:Array(String)}
          AND ${ROW_KEY} IN {keys:Array(String)}
      `,
      params: { tenantId, ...keyParams(keys) },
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
              AND RunId IN {runIds:Array(String)}
              AND ProjectionId IN {projectionIds:Array(String)}
              AND ${ROW_KEY} IN {keys:Array(String)}
              AND concat(${ROW_KEY}, '\\n', toString(toUnixTimestamp64Milli(OccurredAt)))
                IN {versions:Array(String)}
              AND _retention_days > 0
              AND toDateTime(OccurredAt) + toIntervalDay(_retention_days) <= toDateTime({nowSeconds:UInt32})
          `,
          params: {
            tenantId,
            week: String(week),
            nowSeconds: String(nowSeconds),
            ...keyParams(keys),
            versions: versions.map(({ key, version }) => `${key}\n${version}`),
          },
        },
      ],
    });
  }

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    // A target's version goes only with its own trace; a verdict has none, so it goes by its key.
    const owned = rows.flatMap(({ key, traceIds }) => traceIds.map((trace) => `${key}\n${trace}`));
    await this.client.command({
      tenantId,
      table: TABLE_NAME,
      kind: "write",
      sql: `
        ALTER TABLE ${TABLE_NAME} DELETE
        WHERE TenantId = {tenantId:String}
          AND ${ROW_KEY} IN {keys:Array(String)}
          AND ((ResultType = 'evaluator' AND ifNull(TraceId, '') = '')
            OR concat(${ROW_KEY}, '\\n', ifNull(TraceId, '')) IN {owned:Array(String)})
      `,
      params: { tenantId, keys: rows.map((row) => row.key), owned },
      settings: { mutations_sync: 2 },
    });
  }
}
