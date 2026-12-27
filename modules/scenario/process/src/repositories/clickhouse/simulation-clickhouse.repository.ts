import { Buffer } from "node:buffer";

import {
  ClickHouseColumns,
  COUNT_SETTINGS,
  type IdBoundOptions,
  queryWindowed,
  type WindowFragment,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";
import {
  AGENT_TEST_SET_SUFFIX,
  RUN_ACTOR_LABELS,
  type RecordedRunActor,
  VOICE_CALL_SCENARIO_SET_ID,
  SimulationRunStatus,
  type SimulationBatchHistory,
  type SimulationBatchSummary,
  type SimulationExternalSetSummary,
  type SimulationLastResultSummary,
  type SimulationRunData,
  type SimulationSetData,
  type SimulationExportRun,
  type SimulationProjectRunCount,
  type SimulationRunCountsInput,
} from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";

import {
  EVALUATION_COLUMNS_SQL,
  EVALUATION_LIST_COLUMNS_SQL,
} from "../../rules/simulation-evaluation-columns.rules.ts";
import { SimulationRepository } from "../simulation.repository.ts";
import { CRITERIA_COLUMNS } from "./simulation-criteria.mapper.ts";
import {
  holdsRemovedTraceSql,
  LAST_TRACE_REMOVAL_SQL,
  shownMessagesSelectSql,
  shownMessagesSql,
  shownTraceIdsSql,
  withoutRemovedRunsSql,
} from "./simulation-removed-traces.mapper.ts";
import {
  type ClickHouseSimulationRunRow,
  mapClickHouseRowToScenarioRunData,
  mapStatus,
} from "./simulation-run.mapper.ts";

const DEFAULT_SET_ID = "default";

export const TABLE_NAME = "simulation_runs" as const;

export const RUN_ID_CAP = 10000;
/** Project ids per run-count statement: one set parameter, far under the statement size cap. */
const RUN_COUNTS_PROJECT_CHUNK = 1_000;

/**
 * The id-index markers of the set and batch reads; a caller's own date filter stays beside
 * them.
 */
const SET_BOUND = "{{idBound:simulation_runs.ScenarioSetId:scenarioSetIds}}";
const SET_BOUND_T = "{{idBound:simulation_runs.ScenarioSetId:scenarioSetIds:t}}";
const BATCH_BOUND = "{{idBound:simulation_runs.BatchRunId:batchRunId}}";
const BATCH_BOUND_T = "{{idBound:simulation_runs.BatchRunId:batchRunId:t}}";
const BATCHES_BOUND = "{{idBound:simulation_runs.BatchRunId:batchRunIds}}";
const BATCHES_BOUND_T = "{{idBound:simulation_runs.BatchRunId:batchRunIds:t}}";
const ID_BOUND_READ: { idBound: IdBoundOptions } = { idBound: { fallback: "unbounded" } };

/**
 * Sort key for export sweep: ORDER BY, cursor predicate and returned cursor must align or
 * silently drops/repeats boundary runs. Coalesces NULL StartedAt preventing row stranding.
 */
const EXPORT_SORT_KEY = "toUnixTimestamp64Milli(ifNull(t.StartedAt, t.CreatedAt))";

/**
 * Every status a run carries while the batch still owes work: QUEUED and
 * RUNNING belong beside PENDING/IN_PROGRESS since the queue writes them and
 * a batch holding any of the four is not finished.
 */
const RUNNING_STATUSES = "'IN_PROGRESS','PENDING','PENDING_EVALUATION','QUEUED','RUNNING'";

/**
 * Leaves out runs that are not results of a scenario: "Test agent" one-off
 * checks, and the legacy `voice-calls` set pre-#8020 drawer calls landed in.
 * Hidden from every list; a direct link to an old run still opens by id.
 */
const AGENT_TEST_SET_EXCLUSION = `AND NOT endsWith(ScenarioSetId, '${AGENT_TEST_SET_SUFFIX}') AND ScenarioSetId != '${VOICE_CALL_SCENARIO_SET_ID}'`;

/**
 * A run whose setup did not answer is not scored and leaves every pass rate (ADR-180), the rule
 * `isRunNotScored` applies in the browser. Such a run always finishes ERROR, so the status test
 * goes first and only those rows pay for reading the metadata.
 */
export const RUN_NOT_SCORED_EXPR = `(Status = 'ERROR' AND JSONExtractString(ifNull(Metadata, '{}'), 'langwatch', 'hooks', 'setup', 'status') NOT IN ('', 'ok'))`;

/**
 * Batch aggregate SELECT shared by batch history and single-batch summary. SettledCount is
 * complement of RUNNING_STATUSES (not terminal); PENDING_EVALUATION counts as running.
 */
const BATCH_AGGREGATE_COLUMNS = `BatchRunId,
        toString(count())                                               AS TotalCount,
        toString(countIf(Status = 'SUCCESS'))                          AS PassCount,
        toString(countIf(Status IN ('FAILED','FAILURE','ERROR','CANCELLED') AND NOT ${RUN_NOT_SCORED_EXPR})) AS FailCount,
        toString(countIf(Status IN (${RUNNING_STATUSES})))             AS RunningCount,
        toString(countIf(Status NOT IN (${RUNNING_STATUSES})))         AS SettledCount,
        toString(countIf(Status = 'STALLED'))                          AS StalledCount,
        toString(toUnixTimestamp64Milli(max(UpdatedAt)))               AS LastUpdatedAt,
        toString(toUnixTimestamp64Milli(max(CreatedAt)))               AS LastRunAt,
        toString(toUnixTimestamp64Milli(
          minIf(UpdatedAt, Status IN ('SUCCESS','FAILED','FAILURE','ERROR','CANCELLED'))
        )) AS FirstCompletedAt,
        toString(if(
          countIf(Status IN (${RUNNING_STATUSES})) = 0,
          toUnixTimestamp64Milli(max(UpdatedAt)),
          0
        )) AS AllCompletedAt,
        toString(toUnixTimestamp64Milli(min(StartedAt)))                AS MinStartedAt,
        toString(toUnixTimestamp64Milli(max(StartedAt)))                AS MaxStartedAt`;

/** One row of BATCH_AGGREGATE_COLUMNS. Every value arrives as a string. */
type BatchAggregateRow = {
  BatchRunId: string;
  TotalCount: string;
  PassCount: string;
  FailCount: string;
  RunningCount: string;
  SettledCount: string;
  StalledCount: string;
  LastUpdatedAt: string;
  LastRunAt: string;
  FirstCompletedAt: string;
  AllCompletedAt: string;
  MinStartedAt: string;
  MaxStartedAt: string;
};

/** A whole run's columns, read as `t`, given the criteria select list its target answers. */
const runColumns = (criteria: string) => `
  ScenarioRunId, ScenarioId, BatchRunId, ScenarioSetId,
  Status, Name, Description, Metadata,
  ${shownMessagesSelectSql("t.")},
  ${shownMessagesSql("t.", "Id")} AS \`Messages.Id\`,
  ${shownMessagesSql("t.", "Role")} AS \`Messages.Role\`,
  ${shownMessagesSql("t.", "Content")} AS \`Messages.Content\`,
  ${shownMessagesSql("t.", "TraceId")} AS \`Messages.TraceId\`,
  ${shownMessagesSql("t.", "Rest")} AS \`Messages.Rest\`,
  ${shownTraceIdsSql("t.")} AS TraceIds,
  Verdict, Reasoning, MetCriteria, UnmetCriteria, InconclusiveCriteria, Error,
  ${EVALUATION_COLUMNS_SQL},
  ${criteria},
  toString(DurationMs) AS DurationMs,
  TotalCost, RoleCosts, RoleLatencies,
  toString(toUnixTimestamp64Milli(StartedAt)) AS StartedAt,
  toString(toUnixTimestamp64Milli(CreatedAt)) AS CreatedAt,
  toString(toUnixTimestamp64Milli(UpdatedAt)) AS UpdatedAt,
  toString(toUnixTimestamp64Milli(FinishedAt)) AS FinishedAt,
  toString(toUnixTimestamp64Milli(ArchivedAt)) AS ArchivedAt`;

/**
 * Columns for list/grid views: truncated messages (first 6), excludes heavy JSON data.
 * `TotalMessageCount` counts the shown messages before the slice.
 */
const listColumns = (criteria: string) => `
  ScenarioRunId, ScenarioId, BatchRunId, ScenarioSetId,
  Status, Name, Description, Metadata,
  ${shownMessagesSelectSql("t.")},
  toString(arrayCount(is_shown -> is_shown, MessageIsShown)) AS TotalMessageCount,
  arraySlice(${shownMessagesSql("t.", "Id")}, 1, 6) AS \`Messages.Id\`,
  arraySlice(${shownMessagesSql("t.", "Role")}, 1, 6) AS \`Messages.Role\`,
  arraySlice(${shownMessagesSql("t.", "Content")}, 1, 6) AS \`Messages.Content\`,
  CAST([] AS Array(String)) AS \`Messages.TraceId\`,
  CAST([] AS Array(String)) AS \`Messages.Rest\`,
  CAST([] AS Array(String)) AS TraceIds,
  Verdict,
  CAST(NULL AS Nullable(String)) AS Reasoning,
  MetCriteria, UnmetCriteria, InconclusiveCriteria,
  CAST(NULL AS Nullable(String)) AS Error,
  ${EVALUATION_LIST_COLUMNS_SQL},
  ${criteria},
  toString(DurationMs) AS DurationMs,
  TotalCost, RoleCosts, RoleLatencies,
  toString(toUnixTimestamp64Milli(StartedAt)) AS StartedAt,
  toString(toUnixTimestamp64Milli(CreatedAt)) AS CreatedAt,
  toString(toUnixTimestamp64Milli(UpdatedAt)) AS UpdatedAt,
  toString(toUnixTimestamp64Milli(FinishedAt)) AS FinishedAt,
  toString(toUnixTimestamp64Milli(ArchivedAt)) AS ArchivedAt`;

/**
 * The run note, read server-side from run metadata so only the short
 * string crosses the wire — a top-level key an SDK/CI caller also writes;
 * @see specs/suites/run-note-metadata-convention.feature
 */
export const RUN_NOTE_EXPR = "JSONExtractString(ifNull(Metadata, '{}'), 'note')";

/**
 * Who started the run, read server-side from the reserved metadata
 * namespace; the id/label pair is written together — empty id means no
 * person (a project key, or a pre-stamp run). @see specs/scenarios/run-actor-on-runs.feature
 */
const RUN_ACTOR_ID_EXPR = "JSONExtractString(ifNull(Metadata, '{}'), 'langwatch', 'actorId')";
const RUN_ACTOR_LABEL_EXPR = "JSONExtractString(ifNull(Metadata, '{}'), 'langwatch', 'actorLabel')";

/**
 * Page size ceilings for set-level list reads: the trimmed projection caps
 * at 100, a whole-conversation read caps far lower since it reads the full
 * message arrays the trim exists to avoid.
 */
export const LIST_PAGE_LIMIT = 100;
export const FULL_MESSAGES_PAGE_LIMIT = 20;

function groupRunsByBatch(runs: SimulationRunData[]): Map<string, SimulationRunData[]> {
  const byBatch = new Map<string, SimulationRunData[]>();
  for (const run of runs) {
    const existing = byBatch.get(run.batchRunId);
    if (existing) existing.push(run);
    else byBatch.set(run.batchRunId, [run]);
  }
  return byBatch;
}

/** The actor a stored id and label name, or null when they name no person. */
function deriveRunActor(params: {
  id: string | null | undefined;
  label: string | null | undefined;
}): RecordedRunActor | null {
  if (!params.id) return null;
  const label = RUN_ACTOR_LABELS.find((known) => known === params.label);
  return label ? { id: params.id, label } : null;
}

/** Columns for a slim batch-history preview — no full message arrays; read as `t`. */
const PREVIEW_COLUMNS = `
  ScenarioRunId, BatchRunId, Name, Description, Status,
  toString(DurationMs) AS DurationMs,
  toString(toUnixTimestamp64Milli(UpdatedAt)) AS UpdatedAt,
  toString(toUnixTimestamp64Milli(FinishedAt)) AS FinishedAt,
  ${RUN_NOTE_EXPR} AS Note,
  ${RUN_ACTOR_ID_EXPR} AS ActorId,
  ${RUN_ACTOR_LABEL_EXPR} AS ActorLabel,
  ${shownMessagesSelectSql("t.")},
  arraySlice(${shownMessagesSql("t.", "Role")}, 1, 4) AS MessagePreviewRoles,
  arraySlice(${shownMessagesSql("t.", "Content")}, 1, 4) AS MessagePreviewContents` as const;

interface CursorPayload {
  ts: string;
  batchRunId: string;
}

/** Slim per-run row shape for the batch-history preview (step-2 heavy read). */
interface PreviewItemRow {
  ScenarioRunId: string;
  BatchRunId: string;
  Name: string | null;
  Description: string | null;
  Status: string;
  DurationMs: string | null;
  UpdatedAt: string;
  FinishedAt: string | null;
  Note: string;
  ActorId: string;
  ActorLabel: string;
  MessagePreviewRoles: string[];
  MessagePreviewContents: string[];
}

export type SimulationClickHouseClient = {
  query(input: {
    query: string;
    query_params: Record<string, string | string[] | number>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number>;
    /** False when the statement's own time limit is its answer. */
    retryOnTimeout?: false;
    /** A declared tenant set: one organization's projects, bound by `TenantId IN (...)`. */
    tenantIds?: readonly string[];
    /** Set when the read must walk every partition; see the member's cold-scan warning. */
    SKIP_COLD_SCAN_CHECK?: true | undefined;
    /** For a statement carrying `{{idBound}}`: a time the caller has, and today's fallback. */
    idBound?: IdBoundOptions;
  }): Promise<{ json<Result>(): Promise<Result[]> }>;
  /** Absent on a bare driver client (tests): every column is then named. */
  select?(input: Parameters<ClickHouseColumns["select"]>[0]): Promise<string>;
};

type SimulationClickHouseClientResolver = (tenantId: string) => Promise<SimulationClickHouseClient>;

/** The run rows and the id index keyed by the run; the batch and set indexes span runs. */
const ERASED_RUN_TABLES = ["simulation_runs_id_index", "simulation_runs"] as const;
/** The most run ids one delete names: they travel as one query parameter. */
const RUNS_PER_ERASE = 1000;

export class SimulationClickHouseRepository extends SimulationRepository {
  static create(
    resolveClient: SimulationClickHouseClientResolver,
    /** The routed client a GDPR erase deletes through (ADR-217); absent, an erase throws. */
    erasureClient?: ClickHouseQueryClient,
  ): SimulationClickHouseRepository {
    return new SimulationClickHouseRepository(resolveClient, erasureClient);
  }

  async findRunIdsOfTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    if (traceIds.length === 0) return [];
    const found = await this.requireErasureClient().query<{ scenarioRunId: string }>({
      tenantId,
      table: "simulation_runs",
      sql: `
        SELECT DISTINCT ScenarioRunId AS scenarioRunId
        FROM simulation_runs
        WHERE TenantId = {tenantId:String}
          AND (hasAny(TraceIds, {traceIds:Array(String)})
            OR hasAny(\`Messages.TraceId\`, {traceIds:Array(String)}))
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    // In one order, so a retry asks for the same chunks and finds their deletes.
    return found.rows.map((row) => row.scenarioRunId).toSorted();
  }

  async eraseRuns({
    tenantId,
    runIds,
  }: {
    tenantId: string;
    runIds: readonly string[];
  }): Promise<void> {
    const clickhouse = this.requireErasureClient();
    for (let at = 0; at < runIds.length; at += RUNS_PER_ERASE) {
      // The run rows last: a retry finds the runs through them.
      for (const table of ERASED_RUN_TABLES) {
        await clickhouse.mutate({
          mutations: [
            {
              tenantId,
              table,
              change: "DELETE",
              where: "TenantId = {tenantId:String} AND ScenarioRunId IN {runIds:Array(String)}",
              params: { tenantId, runIds: runIds.slice(at, at + RUNS_PER_ERASE) },
            },
          ],
        });
      }
    }
  }

  private requireErasureClient(): ClickHouseQueryClient {
    if (!this.erasureClient)
      throw new Error("The simulation repository was built without its routed client");
    return this.erasureClient;
  }

  /**
   * Cuts a full-message page at a batch boundary: the page limit selects
   * batches (one batch holds every run of a suite) so the cursor always
   * advances by batch; the first batch is kept whole even if oversized.
   */
  static capRunsAtBatchBoundary({
    runs,
    batchRunIds,
    ceiling,
  }: {
    runs: SimulationRunData[];
    batchRunIds: string[];
    ceiling: number;
  }): { runs: SimulationRunData[]; batchesKept: number } {
    const byBatch = groupRunsByBatch(runs);

    const kept: SimulationRunData[] = [];
    let batchesKept = 0;
    for (const batchRunId of batchRunIds) {
      const batch = byBatch.get(batchRunId) ?? [];
      if (kept.length > 0 && kept.length + batch.length > ceiling) break;
      kept.push(...batch);
      batchesKept++;
      if (kept.length >= ceiling) break;
    }

    return { runs: kept, batchesKept };
  }

  static clampPageLimit({
    limit,
    shouldIncludeMessages,
  }: {
    limit: number;
    shouldIncludeMessages: boolean;
  }): number {
    const ceiling = shouldIncludeMessages ? FULL_MESSAGES_PAGE_LIMIT : LIST_PAGE_LIMIT;
    return Math.min(Math.max(1, limit), ceiling);
  }

  static computeStartedAtBoundsForPage(
    rows: { MinStartedAt: string; MaxStartedAt: string }[],
  ): { minMs: number; maxMs: number } | null {
    let minMs = Number.POSITIVE_INFINITY;
    let maxMs = 0;
    for (const row of rows) {
      const lo = Number(row.MinStartedAt);
      const hi = Number(row.MaxStartedAt);
      if (Number.isFinite(lo) && lo > 0) minMs = Math.min(minMs, lo);
      if (Number.isFinite(hi) && hi > 0) maxMs = Math.max(maxMs, hi);
    }
    if (!Number.isFinite(minMs) || maxMs <= 0 || minMs > maxMs) {
      return null;
    }
    return { minMs, maxMs };
  }

  static buildStartedAtWindowClause(window: WindowFragment | null): {
    whereClause: string;
    params: Record<string, string>;
  } {
    if (!window) return { whereClause: "", params: {} };
    return {
      whereClause:
        "AND StartedAt >= fromUnixTimestamp64Milli(toUInt64({minStartedAtMs:String})) " +
        "AND StartedAt <= fromUnixTimestamp64Milli(toUInt64({maxStartedAtMs:String}))",
      params: {
        minStartedAtMs: String(window.fromMs),
        maxStartedAtMs: String(window.toMs),
      },
    };
  }

  private constructor(
    private readonly resolveClient: SimulationClickHouseClientResolver,
    private readonly erasureClient: ClickHouseQueryClient | undefined,
  ) {
    super();
  }

  /** Guards against empty/missing tenantId before delegating to the injected resolver. */
  private async getClient(tenantId: string): Promise<SimulationClickHouseClient> {
    if (!tenantId) {
      throw new Error("tenantId is required for ClickHouse client resolution");
    }
    return this.resolveClient(tenantId);
  }

  /** The criteria select list the tenant's target answers (goose 00101; NO-HOLDS). */
  private async criteriaColumns(tenantId: string): Promise<string> {
    const client = await this.getClient(tenantId);
    const input = { table: TABLE_NAME, columns: CRITERIA_COLUMNS };
    return client.select?.(input) ?? ClickHouseColumns.named(input);
  }

  private async queryRows<T>(
    query: string,
    params: { tenantId: string } & Record<string, string | string[]>,
    options: { declaresFullScan?: boolean; isUsageCount?: boolean; idBound?: IdBoundOptions } = {},
  ): Promise<T[]> {
    const client = await this.getClient(params.tenantId);
    const result = await client.query({
      query,
      query_params: params,
      format: "JSONEachRow",
      ...(options.declaresFullScan === true ? { SKIP_COLD_SCAN_CHECK: true as const } : {}),
      ...(options.isUsageCount === true
        ? { clickhouse_settings: COUNT_SETTINGS, retryOnTimeout: false as const }
        : {}),
      ...(options.idBound === undefined ? {} : { idBound: options.idBound }),
    });
    return result.json<T>();
  }

  async findScenarioSetsData({
    projectId,
    startDate,
    endDate,
  }: {
    projectId: string;
    startDate?: number;
    endDate?: number;
  }): Promise<SimulationSetData[]> {
    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const rows = await this.queryRows<{
      ScenarioSetId: string;
      ScenarioCount: string;
      LastRunAt: string;
    }>(
      `SELECT
        NormalizedSetId AS ScenarioSetId,
        toString(count(*)) AS ScenarioCount,
        toString(toUnixTimestamp64Milli(max(UpdatedAt))) AS LastRunAt
       FROM (
         SELECT
           -- 'default' must match DEFAULT_SET_ID from internal-set-id.ts
           IF(ScenarioSetId = '', 'default', ScenarioSetId) AS NormalizedSetId,
           UpdatedAt,
           ArchivedAt
         FROM ${TABLE_NAME}
         WHERE TenantId = {tenantId:String}
           ${dateFilter.whereClause}
           ${AGENT_TEST_SET_EXCLUSION}
           ${withoutRemovedRunsSql()}
           ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} ${dateFilter.whereClause}`)}
       )
       WHERE ArchivedAt IS NULL
       GROUP BY NormalizedSetId
       ORDER BY LastRunAt DESC`,
      { tenantId: projectId, ...dateFilter.params },
      // As on main: with no start date this lists every set the tenant ever ran.
      { declaresFullScan: startDate === undefined },
    );

    return rows.map((row) => ({
      scenarioSetId: row.ScenarioSetId,
      scenarioCount: parseInt(row.ScenarioCount, 10),
      lastRunAt: Number(row.LastRunAt),
    }));
  }

  async findScenarioRunData({
    projectId,
    scenarioRunId,
  }: {
    projectId: string;
    scenarioRunId: string;
  }): Promise<SimulationRunData | null> {
    // Uses a scalar subquery to find the latest UpdatedAt, avoiding the old
    // pattern that read all heavy columns (Messages, RoleCosts, etc.) across
    // entire granules (~8K rows) for dedup, causing OOM on parts with large
    // payloads.
    const criteria = await this.criteriaColumns(projectId);
    const client = await this.getClient(projectId);
    const result = await client.query({
      query: `SELECT ${runColumns(criteria)},
        toString(${EXPORT_SORT_KEY}) AS ExportSortKey
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         AND t.ScenarioRunId = {scenarioRunId:String}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         {{idBound:simulation_runs.ScenarioRunId:scenarioRunId:t}}
         AND t.UpdatedAt = (
           SELECT max(s.UpdatedAt)
           FROM ${TABLE_NAME} AS s
           WHERE s.TenantId = {tenantId:String}
             AND s.ScenarioRunId = {scenarioRunId:String}
             {{idBound:simulation_runs.ScenarioRunId:scenarioRunId:s}}
         )
       LIMIT 1`,
      query_params: { tenantId: projectId, scenarioRunId },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    const rows = await result.json<ClickHouseSimulationRunRow & { ExportSortKey: string }>();

    const row = rows[0];
    if (!row) return null;
    return mapClickHouseRowToScenarioRunData(row);
  }

  async hasRemovedTrace({
    projectId,
    scenarioRunId,
  }: {
    projectId: string;
    scenarioRunId: string;
  }): Promise<boolean> {
    const rows = await this.queryRows<{ Held: string }>(
      `SELECT toString(count()) AS Held
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         AND t.ScenarioRunId = {scenarioRunId:String}
         {{idBound:simulation_runs.ScenarioRunId:scenarioRunId:t}}
         AND ${holdsRemovedTraceSql("t.")}`,
      { tenantId: projectId, scenarioRunId },
      ID_BOUND_READ,
    );
    return Number(rows[0]?.Held ?? "0") > 0;
  }

  private static mapPreviewItem(r: PreviewItemRow) {
    const baseStatus = mapStatus(r.Status);
    const durationMs = r.DurationMs != null ? parseInt(r.DurationMs, 10) : 0;
    const hasFinished = r.FinishedAt != null && Number(r.FinishedAt) > 0;
    // Stored status is the only truth: unfinished runs collapse to
    // IN_PROGRESS; stalled runs arrive as stored ERROR via the
    // process-manager stall watchdog.
    const resolvedStatus = hasFinished ? baseStatus : SimulationRunStatus.IN_PROGRESS;
    return {
      scenarioRunId: r.ScenarioRunId,
      name: r.Name,
      description: r.Description,
      status: resolvedStatus,
      durationInMs: durationMs,
      messagePreview: (r.MessagePreviewRoles ?? []).map((role, i) => ({
        role,
        content: r.MessagePreviewContents?.[i] ?? "",
      })),
    };
  }

  async listBatchHistoryForScenarioSet({
    projectId,
    scenarioSetId,
    limit = 8,
    cursor,
    startDate,
    endDate,
  }: {
    projectId: string;
    scenarioSetId: string;
    limit?: number;
    cursor?: string;
    startDate?: number;
    endDate?: number;
  }): Promise<SimulationBatchHistory> {
    const validatedLimit = Math.min(Math.max(1, limit), 100);
    const decoded = cursor ? this.decodeCursor(cursor) : null;

    const cursorPredicate = decoded
      ? `((toString(toUnixTimestamp64Milli(max(CreatedAt))) < {cursorTs:String})
         OR (toString(toUnixTimestamp64Milli(max(CreatedAt))) = {cursorTs:String} AND BatchRunId > {cursorBatchRunId:String}))`
      : "1 = 1";

    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const combinedHaving = `HAVING ${[cursorPredicate, dateFilter.havingClause].filter(Boolean).join(" AND ")}`;

    // Step 0: fetch total distinct batch count (runs in parallel with step 1)
    const totalCountPromise = this.queryRows<{ TotalBatchCount: string }>(
      `SELECT toString(count(DISTINCT BatchRunId)) AS TotalBatchCount
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
         ${SET_BOUND}
         ${dateFilter.whereClause}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) ${SET_BOUND} ${dateFilter.whereClause}`)}`,
      {
        tenantId: projectId,
        scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
        ...dateFilter.params,
      },
      ID_BOUND_READ,
    );

    // Step 1: fetch batch-level aggregates
    const batchRowsPromise = this.queryRows<BatchAggregateRow>(
      `SELECT ${BATCH_AGGREGATE_COLUMNS}
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
         ${SET_BOUND}
         ${dateFilter.whereClause}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) ${SET_BOUND} ${dateFilter.whereClause}`)}
       GROUP BY BatchRunId
       ${combinedHaving}
       ORDER BY LastRunAt DESC, BatchRunId ASC
       LIMIT {fetchLimit:UInt32}`,
      {
        tenantId: projectId,
        scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
        ...(decoded ? { cursorTs: decoded.ts, cursorBatchRunId: decoded.batchRunId } : {}),
        ...dateFilter.params,
        fetchLimit: String(validatedLimit + 1),
      },
      ID_BOUND_READ,
    );

    const [totalCountRows, batchRows] = await Promise.all([totalCountPromise, batchRowsPromise]);
    const totalCount = parseInt(totalCountRows[0]?.TotalBatchCount ?? "0", 10);

    const hasMore = batchRows.length > validatedLimit;
    const pageRows = hasMore ? batchRows.slice(0, validatedLimit) : batchRows;

    if (pageRows.length === 0) {
      return {
        batches: [],
        nextCursor: undefined,
        hasMore: false,
        lastUpdatedAt: 0,
        totalCount,
      };
    }

    const lastRow = pageRows[pageRows.length - 1]!;
    const nextCursor = hasMore
      ? this.encodeCursor(lastRow.LastRunAt, lastRow.BatchRunId)
      : undefined;

    const batchRunIds = pageRows.map((r) => r.BatchRunId);

    // Bounds the heavy step-2 read to the page's StartedAt window (from step
    // 1) via queryWindowed so it's metered exactly once (ADR-068): a range
    // runs windowed/hit; no usable range runs unbounded/unwindowed (the old
    // silent widening, now counted). fallback "none": step 1 already bounded
    // these batches, so an empty windowed read is a genuine empty page.
    const startedAtBounds = SimulationClickHouseRepository.computeStartedAtBoundsForPage(pageRows);

    // Step 2: fetch slim item rows (preview columns only)
    const itemRows = await queryWindowed<PreviewItemRow[]>({
      table: TABLE_NAME,
      hintMs: startedAtBounds ? (startedAtBounds.minMs + startedAtBounds.maxMs) / 2 : null,
      windowMs: startedAtBounds ? (startedAtBounds.maxMs - startedAtBounds.minMs) / 2 : undefined,
      fallback: "none",
      isEmpty: (rows) => rows.length === 0,
      run: (window) => {
        const startedAtWindow = SimulationClickHouseRepository.buildStartedAtWindowClause(window);
        // ID_BOUND_SKIP: bounded by its page's own StartedAt window from step 1.
        return this.queryRows<PreviewItemRow>(
          `SELECT ${PREVIEW_COLUMNS}
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         AND t.ScenarioSetId IN ({scenarioSetIds:Array(String)})
         AND t.BatchRunId IN ({batchRunIds:Array(String)})
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         ${startedAtWindow.whereClause}
         ${SimulationClickHouseRepository.qualifiedDedupPredicate("TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) AND BatchRunId IN ({batchRunIds:Array(String)})")}
       ORDER BY CreatedAt ASC`,
          {
            tenantId: projectId,
            scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
            batchRunIds,
            ...startedAtWindow.params,
          },
        );
      },
    });

    // Group items by batchRunId
    const itemsByBatch = new Map<string, typeof itemRows>();
    for (const row of itemRows) {
      const list = itemsByBatch.get(row.BatchRunId) ?? [];
      list.push(row);
      itemsByBatch.set(row.BatchRunId, list);
    }

    let globalLastUpdatedAt = 0;

    const batches: SimulationBatchHistory["batches"] = pageRows.map((b) => {
      const lastUpdatedAt = Number(b.LastUpdatedAt);
      if (lastUpdatedAt > globalLastUpdatedAt) globalLastUpdatedAt = lastUpdatedAt;

      const items = (itemsByBatch.get(b.BatchRunId) ?? []).map((row) =>
        SimulationClickHouseRepository.mapPreviewItem(row),
      );

      const stalledCount = items.filter((i) => i.status === "STALLED").length;

      // Every run of a batch is stamped with the same note at queue time, so
      // the first non-empty one is the batch's note. Reading it here costs no
      // extra query: the preview rows are already loaded.
      const note = (itemsByBatch.get(b.BatchRunId) ?? []).find((r) => r.Note !== "")?.Note ?? null;

      // The actor is stamped on every run of a batch at queue time, the same
      // way the note is, so the first run that names one answers for the
      // batch. It rides the preview rows already loaded, so it costs no query.
      const actorRow = (itemsByBatch.get(b.BatchRunId) ?? []).find((r) => r.ActorId !== "");
      const startedBy = deriveRunActor({
        id: actorRow?.ActorId,
        label: actorRow?.ActorLabel,
      });

      return {
        ...SimulationClickHouseRepository.mapBatchAggregateRow(b),
        stalledCount,
        note,
        startedBy,
        items,
      };
    });

    return {
      batches,
      nextCursor,
      hasMore,
      lastUpdatedAt: globalLastUpdatedAt,
      totalCount,
    };
  }

  /**
   * One batch's counts, addressed by batch run id alone — unique inside the
   * tenant, so this skips the scenario set and preview items the history page
   * fetches. Returns null when the tenant holds no run for that batch.
   */
  async findBatchSummary({
    projectId,
    batchRunId,
  }: {
    projectId: string;
    batchRunId: string;
  }): Promise<SimulationBatchSummary | null> {
    const whereFilters = `TenantId = {tenantId:String} AND BatchRunId = {batchRunId:String} ${BATCH_BOUND}`;

    // The note and the actor are read here and not in BATCH_AGGREGATE_COLUMNS:
    // this query is bounded to one batch, while the history page shares those
    // columns with a step that aggregates over the whole run set.
    const rows = await this.queryRows<
      BatchAggregateRow & { Note: string; ActorId: string; ActorLabel: string }
    >(
      `SELECT ${BATCH_AGGREGATE_COLUMNS},
        anyIf(${RUN_NOTE_EXPR}, ${RUN_NOTE_EXPR} != '')                AS Note,
        anyIf(${RUN_ACTOR_ID_EXPR}, ${RUN_ACTOR_ID_EXPR} != '')        AS ActorId,
        anyIf(${RUN_ACTOR_LABEL_EXPR}, ${RUN_ACTOR_ID_EXPR} != '')     AS ActorLabel
       FROM ${TABLE_NAME}
       WHERE ${whereFilters}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(whereFilters)}
       GROUP BY BatchRunId`,
      { tenantId: projectId, batchRunId },
      ID_BOUND_READ,
    );

    const row = rows[0];
    if (!row) return null;

    return {
      ...SimulationClickHouseRepository.mapBatchAggregateRow(row),
      stalledCount: Number(row.StalledCount),
      note: row.Note === "" ? null : row.Note,
      startedBy: deriveRunActor({ id: row.ActorId, label: row.ActorLabel }),
    };
  }

  async findRunDataForBatchRun({
    projectId,
    scenarioSetId,
    batchRunId,
    sinceTimestamp,
  }: {
    projectId: string;
    scenarioSetId?: string;
    batchRunId: string;
    sinceTimestamp?: number;
  }): Promise<
    | { changed: false; lastUpdatedAt: number }
    | { changed: true; lastUpdatedAt: number; runs: SimulationRunData[] }
  > {
    if (sinceTimestamp !== undefined) {
      const tsRows = await this.queryRows<{ LastUpdatedAt: string }>(
        `SELECT toString(toUnixTimestamp64Milli(greatest(max(UpdatedAt), ${LAST_TRACE_REMOVAL_SQL}))) AS LastUpdatedAt
         FROM ${TABLE_NAME}
         WHERE TenantId = {tenantId:String}
           AND BatchRunId = {batchRunId:String}
           ${BATCH_BOUND}
           AND ArchivedAt IS NULL`,
        { tenantId: projectId, batchRunId },
        ID_BOUND_READ,
      );
      const lastUpdatedAt = Number(tsRows[0]?.LastUpdatedAt ?? "0");
      if (lastUpdatedAt <= sinceTimestamp) {
        return { changed: false, lastUpdatedAt };
      }
    }

    // The batch id identifies the batch within the tenant on its own; the
    // scenario set id narrows the scan when the caller sends one. The CLI's
    // --wait polls with just the batch id. An empty string is a real value
    // that selects the default set, so only an absent id drops the predicate.
    const scenarioSetIds =
      scenarioSetId === undefined
        ? undefined
        : SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId);
    const setFilter = (alias: string) =>
      scenarioSetIds ? `AND ${alias}ScenarioSetId IN ({scenarioSetIds:Array(String)})` : "";
    const criteria = await this.criteriaColumns(projectId);
    const rows = await this.queryRows<ClickHouseSimulationRunRow & { ExportSortKey: string }>(
      `SELECT ${runColumns(criteria)},
        toString(${EXPORT_SORT_KEY}) AS ExportSortKey
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         ${setFilter("t.")}
         AND t.BatchRunId = {batchRunId:String}
         ${BATCH_BOUND_T}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
           SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
           FROM ${TABLE_NAME}
           WHERE TenantId = {tenantId:String}
             ${setFilter("")}
             AND BatchRunId = {batchRunId:String}
             ${BATCH_BOUND}
           GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
         )
       ORDER BY CreatedAt ASC`,
      {
        tenantId: projectId,
        ...(scenarioSetIds ? { scenarioSetIds } : {}),
        batchRunId,
      },
      ID_BOUND_READ,
    );

    const runs = rows.map((row) => mapClickHouseRowToScenarioRunData(row));
    const lastUpdatedAt = runs.reduce((max, r) => Math.max(max, r.timestamp), 0);
    return { changed: true, lastUpdatedAt, runs };
  }

  async findBatchRunCountForScenarioSet({
    projectId,
    scenarioSetId,
    startDate,
    endDate,
  }: {
    projectId: string;
    scenarioSetId: string;
    startDate?: number;
    endDate?: number;
  }): Promise<number> {
    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const rows = await this.queryRows<{ BatchRunCount: string }>(
      `SELECT toString(count(DISTINCT BatchRunId)) AS BatchRunCount
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
         ${SET_BOUND}
         ${dateFilter.whereClause}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) ${SET_BOUND} ${dateFilter.whereClause}`)}`,
      {
        tenantId: projectId,
        scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
        ...dateFilter.params,
      },
      ID_BOUND_READ,
    );
    return parseInt(rows[0]?.BatchRunCount ?? "0", 10);
  }

  async findAllRunDataForScenarioSet({
    projectId,
    scenarioSetId,
  }: {
    projectId: string;
    scenarioSetId: string;
  }): Promise<SimulationRunData[]> {
    const criteria = await this.criteriaColumns(projectId);
    const rows = await this.queryRows<ClickHouseSimulationRunRow & { ExportSortKey: string }>(
      `SELECT ${runColumns(criteria)},
        toString(${EXPORT_SORT_KEY}) AS ExportSortKey
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         AND t.ScenarioSetId IN ({scenarioSetIds:Array(String)})
         ${SET_BOUND_T}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
           SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
           FROM ${TABLE_NAME}
           WHERE TenantId = {tenantId:String}
             AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
             ${SET_BOUND}
           GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
         )
       ORDER BY BatchRunId ASC, CreatedAt ASC
       LIMIT 10000`,
      {
        tenantId: projectId,
        scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
      },
      ID_BOUND_READ,
    );

    return rows.map((row) => mapClickHouseRowToScenarioRunData(row));
  }

  async listRunDataForScenarioSet({
    projectId,
    scenarioSetId,
    limit = 20,
    cursor,
    startDate,
    endDate,
    shouldIncludeMessages = false,
  }: {
    projectId: string;
    scenarioSetId: string;
    limit?: number;
    cursor?: string;
    startDate?: number;
    endDate?: number;
    shouldIncludeMessages?: boolean;
  }): Promise<{
    runs: SimulationRunData[];
    nextCursor?: string;
    hasMore: boolean;
  }> {
    const validatedLimit = SimulationClickHouseRepository.clampPageLimit({
      limit,
      shouldIncludeMessages,
    });
    const decoded = cursor ? this.decodeCursor(cursor) : null;

    const cursorPredicate = decoded
      ? `(
          (toString(toUnixTimestamp64Milli(max(CreatedAt))) < {cursorTs:String})
          OR (toString(toUnixTimestamp64Milli(max(CreatedAt))) = {cursorTs:String} AND BatchRunId > {cursorBatchRunId:String})
        )`
      : "1 = 1";

    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const combinedHaving = `HAVING ${[cursorPredicate, dateFilter.havingClause].filter(Boolean).join(" AND ")}`;

    const batchRows = await this.queryRows<{
      BatchRunId: string;
      MaxCreatedAt: string;
    }>(
      `SELECT
        BatchRunId,
        toString(toUnixTimestamp64Milli(max(CreatedAt))) AS MaxCreatedAt
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
         ${SET_BOUND}
         ${dateFilter.whereClause}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) ${SET_BOUND} ${dateFilter.whereClause}`)}
       GROUP BY BatchRunId
       ${combinedHaving}
       ORDER BY MaxCreatedAt DESC, BatchRunId ASC
       LIMIT {fetchLimit:UInt32}`,
      {
        tenantId: projectId,
        scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId),
        ...(decoded ? { cursorTs: decoded.ts, cursorBatchRunId: decoded.batchRunId } : {}),
        ...dateFilter.params,
        fetchLimit: String(validatedLimit + 1),
      },
      ID_BOUND_READ,
    );

    const hasMore = batchRows.length > validatedLimit;
    const pageRows = hasMore ? batchRows.slice(0, validatedLimit) : batchRows;

    if (pageRows.length === 0) {
      return { runs: [], nextCursor: undefined, hasMore: false };
    }

    const lastRow = pageRows[pageRows.length - 1];

    const nextCursor =
      lastRow && hasMore ? this.encodeCursor(lastRow.MaxCreatedAt, lastRow.BatchRunId) : undefined;

    const batchRunIds = pageRows.map((r) => r.BatchRunId);
    const runs = await this.getRunsForBatchIds({
      projectId,
      batchRunIds,
      scenarioSetId,
      shouldIncludeMessages,
    });

    if (!shouldIncludeMessages) return { runs, nextCursor, hasMore };

    const capped = SimulationClickHouseRepository.capRunsAtBatchBoundary({
      runs,
      batchRunIds,
      ceiling: FULL_MESSAGES_PAGE_LIMIT,
    });
    if (capped.batchesKept === pageRows.length) {
      return { runs: capped.runs, nextCursor, hasMore };
    }
    const lastKept = pageRows[capped.batchesKept - 1]!;
    return {
      runs: capped.runs,
      nextCursor: this.encodeCursor(lastKept.MaxCreatedAt, lastKept.BatchRunId),
      hasMore: true,
    };
  }

  /**
   * Newest UpdatedAt across every live run, for the cheap change check. Reads
   * the same rows the page reads; an agent test run is excluded here too
   * since it never reaches the page and would report a phantom change.
   */
  private async readMaxUpdatedAt(projectId: string): Promise<number> {
    const tsRows = await this.queryRows<{ LastUpdatedAt: string }>(
      `SELECT toString(toUnixTimestamp64Milli(greatest(max(UpdatedAt), ${LAST_TRACE_REMOVAL_SQL}))) AS LastUpdatedAt
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         AND ArchivedAt IS NULL
         ${AGENT_TEST_SET_EXCLUSION}`,
      { tenantId: projectId },
    );
    return Number(tsRows[0]?.LastUpdatedAt ?? "0");
  }

  /**
   * One page of batch ids, newest first, cursor + date filter applied. NOTE:
   * aliased as NormalizedSetId, not ScenarioSetId, on purpose — aliasing as
   * ScenarioSetId would shadow the dedup IN-tuple's column and ClickHouse would reject the query.
   */
  private async selectBatchPage({
    projectId,
    decoded,
    startDate,
    endDate,
    fetchLimit,
  }: {
    projectId: string;
    decoded: CursorPayload | null;
    startDate?: number;
    endDate?: number;
    fetchLimit: number;
  }): Promise<{ BatchRunId: string; MaxCreatedAt: string; NormalizedSetId: string }[]> {
    const cursorPredicate = decoded
      ? `(
          (toString(toUnixTimestamp64Milli(max(CreatedAt))) < {cursorTs:String})
          OR (toString(toUnixTimestamp64Milli(max(CreatedAt))) = {cursorTs:String} AND BatchRunId > {cursorBatchRunId:String})
        )`
      : "1 = 1";

    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const combinedHaving = `HAVING ${[cursorPredicate, dateFilter.havingClause].filter(Boolean).join(" AND ")}`;

    return this.queryRows<{
      BatchRunId: string;
      MaxCreatedAt: string;
      NormalizedSetId: string;
    }>(
      `SELECT
        BatchRunId,
        toString(toUnixTimestamp64Milli(max(CreatedAt))) AS MaxCreatedAt,
        any(IF(ScenarioSetId = '', 'default', ScenarioSetId)) AS NormalizedSetId -- Must match DEFAULT_SET_ID from internal-set-id.ts
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         ${dateFilter.whereClause}
         AND ArchivedAt IS NULL
         ${withoutRemovedRunsSql()}
         ${AGENT_TEST_SET_EXCLUSION}
         ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} ${dateFilter.whereClause}`)}
       GROUP BY BatchRunId
       ${combinedHaving}
       ORDER BY MaxCreatedAt DESC, BatchRunId ASC
       LIMIT {fetchLimit:UInt32}`,
      {
        tenantId: projectId,
        ...(decoded ? { cursorTs: decoded.ts, cursorBatchRunId: decoded.batchRunId } : {}),
        ...dateFilter.params,
        fetchLimit: String(fetchLimit),
      },
    );
  }

  /**
   * Stops a full-message page at a batch boundary and moves the cursor to the
   * last batch that was kept.
   */
  private capPageAtBatchBoundary({
    runs,
    pageRows,
    nextCursor,
    hasMore,
  }: {
    runs: SimulationRunData[];
    pageRows: { BatchRunId: string; MaxCreatedAt: string }[];
    nextCursor?: string;
    hasMore: boolean;
  }): { runs: SimulationRunData[]; nextCursor?: string; hasMore: boolean } {
    const capped = SimulationClickHouseRepository.capRunsAtBatchBoundary({
      runs,
      batchRunIds: pageRows.map((row) => row.BatchRunId),
      ceiling: FULL_MESSAGES_PAGE_LIMIT,
    });
    const cutShort = capped.batchesKept < pageRows.length;
    const lastKept = pageRows[capped.batchesKept - 1];
    return {
      runs: capped.runs,
      nextCursor:
        cutShort && lastKept
          ? this.encodeCursor(lastKept.MaxCreatedAt, lastKept.BatchRunId)
          : nextCursor,
      hasMore: cutShort ? true : hasMore,
    };
  }

  async findRunDataForAllSuites({
    projectId,
    limit = 20,
    cursor,
    startDate,
    endDate,
    sinceTimestamp,
    shouldIncludeMessages = false,
  }: {
    projectId: string;
    limit?: number;
    cursor?: string;
    startDate?: number;
    endDate?: number;
    sinceTimestamp?: number;
    shouldIncludeMessages?: boolean;
  }): Promise<
    | { changed: false; lastUpdatedAt: number }
    | {
        changed: true;
        lastUpdatedAt: number;
        runs: SimulationRunData[];
        scenarioSetIds: Record<string, string>;
        nextCursor?: string;
        hasMore: boolean;
      }
  > {
    // Cheap timestamp check: skip heavy query if nothing changed
    if (sinceTimestamp !== undefined) {
      const lastUpdatedAt = await this.readMaxUpdatedAt(projectId);
      if (lastUpdatedAt <= sinceTimestamp) {
        return { changed: false, lastUpdatedAt };
      }
    }

    const validatedLimit = SimulationClickHouseRepository.clampPageLimit({
      limit,
      shouldIncludeMessages,
    });
    const decoded = cursor ? this.decodeCursor(cursor) : null;

    const batchRows = await this.selectBatchPage({
      projectId,
      decoded,
      startDate,
      endDate,
      fetchLimit: validatedLimit + 1,
    });

    const hasMore = batchRows.length > validatedLimit;
    const pageRows = hasMore ? batchRows.slice(0, validatedLimit) : batchRows;

    if (pageRows.length === 0) {
      return {
        changed: true,
        lastUpdatedAt: 0,
        runs: [],
        scenarioSetIds: {},
        nextCursor: undefined,
        hasMore: false,
      };
    }

    const lastRow = pageRows[pageRows.length - 1]!;
    const nextCursor = hasMore
      ? this.encodeCursor(lastRow.MaxCreatedAt, lastRow.BatchRunId)
      : undefined;

    const scenarioSetIds: Record<string, string> = {};
    for (const row of pageRows) {
      scenarioSetIds[row.BatchRunId] = row.NormalizedSetId;
    }

    const batchRunIds = pageRows.map((r) => r.BatchRunId);
    const runs = await this.getRunsForBatchIds({
      projectId,
      batchRunIds,
      shouldIncludeMessages,
    });
    const lastUpdatedAt = runs.reduce((max, r) => Math.max(max, r.timestamp), 0);

    if (!shouldIncludeMessages) {
      return {
        changed: true,
        lastUpdatedAt,
        runs,
        scenarioSetIds,
        nextCursor,
        hasMore,
      };
    }

    return {
      changed: true,
      lastUpdatedAt,
      scenarioSetIds,
      ...this.capPageAtBatchBoundary({ runs, pageRows, nextCursor, hasMore }),
    };
  }

  async findLastUpdatedAt({
    projectId,
    scenarioSetId,
    startDate,
    endDate,
  }: {
    projectId: string;
    scenarioSetId?: string;
    startDate?: number;
    endDate?: number;
  }): Promise<number> {
    // Freshness probes poll frequently, so an unbounded StartedAt window
    // (scanning every partition, including cold storage) is never acceptable
    // here — floor the window at 30 days when the caller omits it.
    const dateFilter = SimulationClickHouseRepository.buildDateFilter({
      startDate: startDate ?? nowInstant().subtract({ hours: 30 * 24 }).epochMilliseconds,
      endDate,
    });
    const setFilter = scenarioSetId ? "AND ScenarioSetId IN ({scenarioSetIds:Array(String)})" : "";

    // max(UpdatedAt) over all versions equals the latest version's UpdatedAt
    // (ReplacingMergeTree version column), so no dedup subquery is needed.
    // Reads only light columns; the StartedAt window prunes partitions.
    const rows = await this.queryRows<{ LastUpdatedAt: string | null }>(
      `SELECT toString(toUnixTimestamp64Milli(greatest(max(UpdatedAt), ${LAST_TRACE_REMOVAL_SQL}))) AS LastUpdatedAt
       FROM ${TABLE_NAME}
       WHERE TenantId = {tenantId:String}
         ${setFilter}
         ${dateFilter.whereClause}`,
      {
        tenantId: projectId,
        ...(scenarioSetId
          ? { scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId) }
          : {}),
        ...dateFilter.params,
      },
    );

    return Number(rows[0]?.LastUpdatedAt ?? "0");
  }

  async findExternalSetSummaries(params: {
    projectId: string;
    startDate?: number;
    endDate?: number;
  }): Promise<SimulationExternalSetSummary[]> {
    return this.getSetSummaries({ ...params, filter: "external" });
  }

  async findInternalSuiteSummaries(params: {
    projectId: string;
    startDate?: number;
    endDate?: number;
  }): Promise<SimulationExternalSetSummary[]> {
    return this.getSetSummaries({ ...params, filter: "internal-suites" });
  }

  /**
   * ⚠️  KEEP IN SYNC: the content panel computes pass rate on the frontend
   * with its own formula (passed / settled, excluding in-progress/queued).
   * Update run-history-transforms.ts → computeGroupSummary() too.
   */
  private async getSetSummaries({
    projectId,
    startDate,
    endDate,
    filter,
  }: {
    projectId: string;
    startDate?: number;
    endDate?: number;
    filter: "external" | "internal-suites";
  }): Promise<SimulationExternalSetSummary[]> {
    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });

    const havingClause = dateFilter.havingClause ? `HAVING ${dateFilter.havingClause}` : "";

    const wherePredicate =
      filter === "external"
        ? `AND NOT startsWith(ScenarioSetId, '__internal__') ${AGENT_TEST_SET_EXCLUSION}`
        : "AND startsWith(ScenarioSetId, '__internal__') AND endsWith(ScenarioSetId, '__suite')";

    // External sets normalize empty ScenarioSetId to 'default'
    const selectId =
      filter === "external"
        ? "IF(ScenarioSetId = '', 'default', ScenarioSetId) AS NormalizedSetId"
        : "ScenarioSetId AS NormalizedSetId";

    const rows = await this.queryRows<{
      ScenarioSetId: string;
      TotalCount: string;
      PassCount: string;
      FailCount: string;
      LastRunAt: string;
    }>(
      `SELECT
        NormalizedSetId AS ScenarioSetId,
        toString(argMax(SettledCount, MinStartedAtMs)) AS TotalCount,
        toString(argMax(PassCount, MinStartedAtMs)) AS PassCount,
        toString(argMax(FailCount, MinStartedAtMs)) AS FailCount,
        toString(max(MinStartedAtMs)) AS LastRunAt
       FROM (
         SELECT
           NormalizedSetId,
           BatchRunId,
           -- Settled is the complement of the running statuses, the same
           -- list the batch aggregate uses; a run that was not scored is out of the pass rate.
           countIf(Status NOT IN (${RUNNING_STATUSES}) AND NOT NotScored) AS SettledCount,
           countIf(Status = 'SUCCESS') AS PassCount,
           countIf(Status IN ('FAILED','FAILURE','ERROR','STALLED','CANCELLED') AND NOT NotScored) AS FailCount,
           -- Use min(StartedAt) to match frontend's minTimestamp (batch creation time)
           toUnixTimestamp64Milli(min(if(StartedAt IS NOT NULL, StartedAt, CreatedAt))) AS MinStartedAtMs
         FROM (
           SELECT ${selectId}, BatchRunId, Status, CreatedAt, StartedAt, ArchivedAt,
             ${RUN_NOT_SCORED_EXPR} AS NotScored
           FROM ${TABLE_NAME}
           WHERE TenantId = {tenantId:String}
             ${wherePredicate}
             ${dateFilter.whereClause}
             ${withoutRemovedRunsSql()}
             ${SimulationClickHouseRepository.simulationRunDedupPredicate(`TenantId = {tenantId:String} ${wherePredicate} ${dateFilter.whereClause}`)}
         )
         WHERE ArchivedAt IS NULL
         GROUP BY NormalizedSetId, BatchRunId
         ${havingClause}
       )
       GROUP BY NormalizedSetId
       ORDER BY LastRunAt DESC`,
      { tenantId: projectId, ...dateFilter.params },
    );

    return rows.map((row) => ({
      scenarioSetId: row.ScenarioSetId,
      passedCount: Number(row.PassCount),
      failedCount: Number(row.FailCount),
      totalCount: Number(row.TotalCount),
      lastRunTimestamp: Number(row.LastRunAt),
    }));
  }

  /**
   * Latest run result per scenario in the window, for the scenarios table's
   * last-result cells. "Latest" via argMax(UpdatedAt) on deduped runs; the
   * dedup subquery keeps ArchivedAt honest since older versions carry NULL.
   */
  async findLastResultSummaries({
    projectId,
    scenarioIds,
    startDate,
    endDate,
  }: {
    projectId: string;
    scenarioIds?: string[];
    startDate?: number;
    endDate?: number;
  }): Promise<SimulationLastResultSummary[]> {
    if (scenarioIds !== undefined && scenarioIds.length === 0) {
      return [];
    }
    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });
    const scenarioFilter =
      scenarioIds !== undefined ? "AND ScenarioId IN ({scenarioIds:Array(String)})" : "";
    const whereFilters = `TenantId = {tenantId:String} AND ScenarioId != '' ${scenarioFilter} ${dateFilter.whereClause} ${AGENT_TEST_SET_EXCLUSION}`;

    const rows = await this.queryRows<{
      ScenarioId: string;
      LastStatus: string;
      MetCriteriaCount: string;
      UnmetCriteriaCount: string;
      LastRunAt: string;
      LastBatchRunId: string;
      LastScenarioSetId: string;
      LastDurationMs: string;
      LastTotalCost: string;
    }>(
      // Duration and cost ride the same argMax as the verdict, stringified
      // with '' for NULL first: an aggregate over the raw Nullable column
      // would skip NULL rows and serve an older run's value for a latest run
      // that has none yet.
      `SELECT
        ScenarioId,
        argMax(Status, UpdatedAt)                                   AS LastStatus,
        toString(argMax(length(MetCriteria), UpdatedAt))            AS MetCriteriaCount,
        toString(argMax(length(UnmetCriteria), UpdatedAt))          AS UnmetCriteriaCount,
        toString(toUnixTimestamp64Milli(max(ifNull(StartedAt, CreatedAt)))) AS LastRunAt,
        argMax(BatchRunId, UpdatedAt)                               AS LastBatchRunId,
        argMax(ScenarioSetId, UpdatedAt)                            AS LastScenarioSetId,
        argMax(ifNull(toString(DurationMs), ''), UpdatedAt)         AS LastDurationMs,
        argMax(ifNull(toString(TotalCost), ''), UpdatedAt)          AS LastTotalCost
       FROM (
         SELECT ScenarioId, Status, MetCriteria, UnmetCriteria, BatchRunId,
                ScenarioSetId, DurationMs, TotalCost,
                StartedAt, CreatedAt, UpdatedAt, ArchivedAt
         FROM ${TABLE_NAME}
         WHERE ${whereFilters}
           ${withoutRemovedRunsSql()}
           ${SimulationClickHouseRepository.simulationRunDedupPredicate(whereFilters)}
       )
       WHERE ArchivedAt IS NULL
       GROUP BY ScenarioId`,
      {
        tenantId: projectId,
        ...(scenarioIds !== undefined ? { scenarioIds } : {}),
        ...dateFilter.params,
      },
    );

    return rows.map((row) => ({
      scenarioId: row.ScenarioId,
      status: mapStatus(row.LastStatus),
      metCriteriaCount: Number(row.MetCriteriaCount),
      unmetCriteriaCount: Number(row.UnmetCriteriaCount),
      lastRunAt: Number(row.LastRunAt),
      batchRunId: row.LastBatchRunId,
      scenarioSetId: row.LastScenarioSetId,
      durationInMs: row.LastDurationMs === "" ? null : Number(row.LastDurationMs),
      totalCost: row.LastTotalCost === "" ? null : Number(row.LastTotalCost),
    }));
  }

  async findAllRunIdsForSet({
    projectId,
    scenarioSetId,
  }: {
    projectId: string;
    scenarioSetId: string;
  }): Promise<{ runIds: string[]; reachedCap: boolean }> {
    const client = await this.getClient(projectId);
    // The default set is stored as '' but addressed as 'default' (and
    // vice-versa). Expand to both storage forms so archiving the default
    // set matches its rows — the same normalization every other set-scoped
    // query uses via expandSetIdFilter.
    const scenarioSetIds = SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId);
    // Dedup to the latest version per run before applying ArchivedAt IS NULL.
    // simulation_runs is ReplacingMergeTree(UpdatedAt); without dedup, an
    // older non-archived row can satisfy the filter even after the run was
    // archived, re-dispatching deletions for already-archived runs.
    const result = await client.query({
      query: `SELECT DISTINCT ScenarioRunId
              FROM ${TABLE_NAME}
              WHERE TenantId = {tenantId:String}
                AND ScenarioSetId IN ({scenarioSetIds:Array(String)})
                ${SET_BOUND}
                AND ArchivedAt IS NULL
                ${SimulationClickHouseRepository.simulationRunDedupPredicate(
                  `TenantId = {tenantId:String} AND ScenarioSetId IN ({scenarioSetIds:Array(String)}) ${SET_BOUND}`,
                )}
              LIMIT ${RUN_ID_CAP}`,
      query_params: { tenantId: projectId, scenarioSetIds },
      format: "JSONEachRow",
      ...ID_BOUND_READ,
    });
    const rows = await result.json<{ ScenarioRunId: string }>();
    const runIds = rows.map((r) => r.ScenarioRunId);
    return { runIds, reachedCap: runIds.length === RUN_ID_CAP };
  }

  // ---- Export sweep ----

  async countRunsForExport({
    projectId,
    scenarioSetId,
    scenarioId,
    startDate,
    endDate,
  }: {
    projectId: string;
    scenarioSetId?: string;
    scenarioId?: string;
    startDate?: number;
    endDate?: number;
  }): Promise<number> {
    const { stableClause, setBound, dateClause, params } = this.buildExportFilters({
      scenarioSetId,
      scenarioId,
      startDate,
      endDate,
    });

    const rows = await this.queryRows<{ Total: string }>(
      `SELECT toString(count()) AS Total
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         ${stableClause}
         ${setBound.outer}
         ${dateClause}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         ${SimulationClickHouseRepository.qualifiedDedupPredicate(`TenantId = {tenantId:String} ${SimulationClickHouseRepository.unqualify(stableClause)} ${setBound.inner}`)}`,
      { tenantId: projectId, ...params },
      ID_BOUND_READ,
    );

    return Number(rows[0]?.Total ?? "0");
  }

  /** One project at a time, so each read routes to the tenant's server, and added up. */
  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<number> {
    const window = (column: string) =>
      since === undefined
        ? ""
        : `AND ${column} >= fromUnixTimestamp64Milli(toUInt64({since:String}))`;
    const totals = await Promise.all(
      [...new Set(projectIds)].map(async (tenantId) => {
        const rows = await this.queryRows<{ Total: string }>(
          `SELECT toString(count()) AS Total
           FROM ${TABLE_NAME} AS t
           WHERE t.TenantId = {tenantId:String}
             ${window("t.StartedAt")}
             AND t.ArchivedAt IS NULL
             AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
               SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
               FROM ${TABLE_NAME}
               WHERE TenantId = {tenantId:String}
                 ${window("StartedAt")}
               GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
             )`,
          since === undefined ? { tenantId } : { tenantId, since: String(since) },
          { isUsageCount: true },
        );
        return Number(rows[0]?.Total ?? "0");
      }),
    );
    return totals.reduce((sum, total) => sum + total, 0);
  }

  /**
   * One read for the whole organization, routed by its first project
   * (gateway-spend-events precedent).
   */
  async countOrganizationRuns({ projectIds }: { projectIds: readonly string[] }): Promise<number> {
    const tenantIds = [...new Set(projectIds)];
    const [routingTenant] = tenantIds;
    if (routingTenant === undefined) return 0;
    const placeholders = tenantIds.map((_, i) => `{tenant${i}:String}`).join(", ");
    const client = await this.getClient(routingTenant);
    const result = await client.query({
      query: `SELECT toString(count()) AS Total
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId IN (${placeholders})
         AND t.ArchivedAt IS NULL
         AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
           SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
           FROM ${TABLE_NAME}
           WHERE TenantId IN (${placeholders})
           GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
         )`,
      query_params: Object.fromEntries(tenantIds.map((id, i) => [`tenant${i}`, id])),
      format: "JSONEachRow",
      tenantIds,
    });
    const [row] = await result.json<{ Total: string }>();
    return Number(row?.Total ?? "0");
  }

  /**
   * One set read per chunk of one organization's projects, one chunk after another, each routed
   * by its first project; latest version per run, one row per project with runs in the window.
   */
  async findRunCountsByProject({
    projectIds,
    since,
    until,
  }: SimulationRunCountsInput): Promise<SimulationProjectRunCount[]> {
    const asked = [...new Set(projectIds)];
    const windowOf = (alias: string) =>
      `${alias}StartedAt >= fromUnixTimestamp64Milli(toInt64({since:String}))
         AND ${alias}StartedAt < fromUnixTimestamp64Milli(toInt64({until:String}))`;
    const rows: { ProjectId: string; Runs: string; Suites: string; Failed: string }[] = [];
    for (let start = 0; start < asked.length; start += RUN_COUNTS_PROJECT_CHUNK) {
      const tenantIds = asked.slice(start, start + RUN_COUNTS_PROJECT_CHUNK);
      const [routingTenant] = tenantIds;
      if (routingTenant === undefined) break;
      const client = await this.getClient(routingTenant);
      const result = await client.query({
        query: `SELECT t.TenantId AS ProjectId,
                toString(count()) AS Runs,
                toString(uniqExact(if(t.ScenarioSetId = '', {defaultSetId:String}, t.ScenarioSetId))) AS Suites,
                toString(countIf(t.Status IN ('FAILED', 'ERROR'))) AS Failed
         FROM ${TABLE_NAME} AS t
         WHERE t.TenantId IN ({tenantIds:Array(String)})
           AND ${windowOf("t.")}
           AND t.ArchivedAt IS NULL
           AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
             SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
             FROM ${TABLE_NAME}
             WHERE TenantId IN ({tenantIds:Array(String)})
               AND ${windowOf("")}
             GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
           )
         GROUP BY t.TenantId`,
        query_params: {
          tenantIds,
          since: String(since),
          until: String(until),
          defaultSetId: DEFAULT_SET_ID,
        },
        format: "JSONEachRow",
        tenantIds,
      });
      rows.push(
        ...(await result.json<{
          ProjectId: string;
          Runs: string;
          Suites: string;
          Failed: string;
        }>()),
      );
    }
    return rows
      .map((row) => ({
        projectId: row.ProjectId,
        runs: Number(row.Runs),
        suites: Number(row.Suites),
        failedRuns: Number(row.Failed),
      }))
      .filter((count) => count.runs > 0);
  }

  /**
   * Forward-only CSV export via keyset pagination (not OFFSET) on (StartedAt, ScenarioRunId),
   * reading runColumns (not listColumns), unlike findRunDataForAllSuites which is capped.
   */
  async listRunsForExport({
    projectId,
    scenarioSetId,
    scenarioId,
    startDate,
    endDate,
    limit,
    cursor,
  }: {
    projectId: string;
    scenarioSetId?: string;
    scenarioId?: string;
    startDate?: number;
    endDate?: number;
    limit: number;
    cursor?: string;
  }): Promise<{
    runs: SimulationExportRun[];
    nextCursor?: string;
    hasMore: boolean;
  }> {
    const validatedLimit = Math.min(Math.max(1, limit), 500);
    const decoded = cursor ? this.decodeExportCursor(cursor) : null;

    const { stableClause, setBound, dateClause, params } = this.buildExportFilters({
      scenarioSetId,
      scenarioId,
      startDate,
      endDate,
    });

    const cursorPredicate = decoded
      ? `AND (
          (${EXPORT_SORT_KEY} > toUInt64({cursorTs:String}))
          OR (${EXPORT_SORT_KEY} = toUInt64({cursorTs:String}) AND t.ScenarioRunId > {cursorRunId:String})
        )`
      : "";

    const criteria = await this.criteriaColumns(projectId);
    const rows = await this.queryRows<ClickHouseSimulationRunRow & { ExportSortKey: string }>(
      `SELECT ${runColumns(criteria)},
        toString(${EXPORT_SORT_KEY}) AS ExportSortKey
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         ${stableClause}
         ${setBound.outer}
         ${dateClause}
         ${cursorPredicate}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         ${SimulationClickHouseRepository.qualifiedDedupPredicate(`TenantId = {tenantId:String} ${SimulationClickHouseRepository.unqualify(stableClause)} ${setBound.inner}`)}
       ORDER BY ${EXPORT_SORT_KEY} ASC, t.ScenarioRunId ASC
       LIMIT {fetchLimit:UInt32}`,
      {
        tenantId: projectId,
        ...params,
        ...(decoded ? { cursorTs: decoded.ts, cursorRunId: decoded.scenarioRunId } : {}),
        fetchLimit: String(validatedLimit + 1),
      },
      ID_BOUND_READ,
    );

    const hasMore = rows.length > validatedLimit;
    const pageRows = hasMore ? rows.slice(0, validatedLimit) : rows;

    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? this.encodeExportCursor(lastRow.ExportSortKey, lastRow.ScenarioRunId)
        : undefined;

    return {
      runs: pageRows.map((row) => ({
        ...mapClickHouseRowToScenarioRunData(row),
        scenarioSetId: row.ScenarioSetId === "" ? DEFAULT_SET_ID : row.ScenarioSetId,
        traceIds: row.TraceIds ?? [],
      })),
      nextCursor,
      hasMore,
    };
  }

  /**
   * Keeps export rows and their count on one filter definition. StartedAt
   * range applies only after the latest version wins (it changes between
   * row versions); outcome filtering stays after mapping (run history's derived categories).
   */
  private buildExportFilters({
    scenarioSetId,
    scenarioId,
    startDate,
    endDate,
  }: {
    scenarioSetId?: string;
    scenarioId?: string;
    startDate?: number;
    endDate?: number;
  }): {
    stableClause: string;
    /** The set's id-index markers, outer (`t`) and inner; empty when no set narrows the read. */
    setBound: { outer: string; inner: string };
    dateClause: string;
    params: Record<string, string | string[]>;
  } {
    const stableParts: string[] = [];
    const params: Record<string, string | string[]> = {};

    if (scenarioSetId) {
      stableParts.push("t.ScenarioSetId IN ({exportSetIds:Array(String)})");
      params.exportSetIds = SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId);
    }

    if (scenarioId) {
      stableParts.push("t.ScenarioId = {exportScenarioId:String}");
      params.exportScenarioId = scenarioId;
    }

    const dateFilter = SimulationClickHouseRepository.buildDateFilter({ startDate, endDate });
    let dateClause = "";
    if (dateFilter.whereClause) {
      // buildDateFilter emits unqualified column names; the export queries read
      // through the `t` alias, so qualify them here.
      dateClause = dateFilter.whereClause.replace(/StartedAt/g, "t.StartedAt");
      Object.assign(params, dateFilter.params);
    }

    const exportSetBound = (alias: string) =>
      scenarioSetId ? `{{idBound:simulation_runs.ScenarioSetId:exportSetIds${alias}}}` : "";
    return {
      stableClause: stableParts.length > 0 ? `AND ${stableParts.join(" AND ")}` : "",
      setBound: { outer: exportSetBound(":t"), inner: exportSetBound("") },
      dateClause,
      params,
    };
  }

  // ---- Cursor helpers ----

  /**
   * Export cursors key on (StartedAt, ScenarioRunId); the batch cursors below
   * key on (max(CreatedAt), BatchRunId). Separate encoders rather than one
   * shared pair so neither payload carries a field named for the other's key.
   */
  private encodeExportCursor(ts: string, scenarioRunId: string): string {
    return Buffer.from(JSON.stringify({ ts, scenarioRunId })).toString("base64");
  }

  private decodeExportCursor(cursor: string): { ts: string; scenarioRunId: string } | null {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, "base64").toString("utf-8")) as Record<
        string,
        unknown
      >;
      if (typeof parsed.ts !== "string" || typeof parsed.scenarioRunId !== "string") {
        return null;
      }
      return { ts: parsed.ts, scenarioRunId: parsed.scenarioRunId };
    } catch {
      return null;
    }
  }

  private encodeCursor(ts: string, batchRunId: string): string {
    const payload: CursorPayload = { ts, batchRunId };
    return Buffer.from(JSON.stringify(payload)).toString("base64");
  }

  private decodeCursor(cursor: string): CursorPayload | null {
    try {
      const json = Buffer.from(cursor, "base64").toString("utf-8");
      const parsed = JSON.parse(json) as Record<string, unknown>;
      if (typeof parsed.ts !== "string" || typeof parsed.batchRunId !== "string") {
        return null;
      }
      return { ts: parsed.ts, batchRunId: parsed.batchRunId };
    } catch {
      return null;
    }
  }

  // ---- Batch helper ----

  private async getRunsForBatchIds({
    projectId,
    batchRunIds,
    scenarioSetId,
    shouldIncludeMessages = false,
  }: {
    projectId: string;
    batchRunIds: string[];
    scenarioSetId?: string;
    /**
     * Reads the full message arrays instead of the trimmed list projection.
     * Heavy: only for a caller that asked for whole conversations, and only
     * with the page size already capped by FULL_MESSAGES_PAGE_LIMIT.
     */
    shouldIncludeMessages?: boolean;
  }): Promise<SimulationRunData[]> {
    if (batchRunIds.length === 0) return [];

    const setFilter = scenarioSetId
      ? "AND t.ScenarioSetId IN ({scenarioSetIds:Array(String)})"
      : "";
    const innerSetFilter = scenarioSetId
      ? "AND ScenarioSetId IN ({scenarioSetIds:Array(String)})"
      : "";

    const criteria = await this.criteriaColumns(projectId);
    const rows = await this.queryRows<ClickHouseSimulationRunRow>(
      `SELECT ${shouldIncludeMessages ? runColumns(criteria) : listColumns(criteria)}
       FROM ${TABLE_NAME} AS t
       WHERE t.TenantId = {tenantId:String}
         AND t.BatchRunId IN ({batchRunIds:Array(String)})
         ${BATCHES_BOUND_T}
         ${setFilter}
         AND t.ArchivedAt IS NULL
         ${withoutRemovedRunsSql("t.")}
         AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
           SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
           FROM ${TABLE_NAME}
           WHERE TenantId = {tenantId:String}
             AND BatchRunId IN ({batchRunIds:Array(String)})
             ${BATCHES_BOUND}
             ${innerSetFilter}
           GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
         )
       ORDER BY CreatedAt ASC
       LIMIT 5000`,
      {
        tenantId: projectId,
        batchRunIds,
        ...(scenarioSetId
          ? { scenarioSetIds: SimulationClickHouseRepository.expandSetIdFilter(scenarioSetId) }
          : {}),
      },
      ID_BOUND_READ,
    );

    return rows.map((row) => mapClickHouseRowToScenarioRunData(row));
  }

  private static expandSetIdFilter(scenarioSetId: string): string[] {
    return scenarioSetId === DEFAULT_SET_ID || scenarioSetId === ""
      ? [DEFAULT_SET_ID, ""]
      : [scenarioSetId];
  }

  /**
   * Maps a batch aggregate row to the shared summary counts. stalledCount and
   * note stay out: the history page reads them from its own preview items,
   * the single-batch summary from its own aggregate/StalledCount column.
   */
  private static mapBatchAggregateRow(
    row: BatchAggregateRow,
  ): Omit<SimulationBatchSummary, "stalledCount" | "note" | "startedBy"> {
    const firstCompletedAt = Number(row.FirstCompletedAt);
    const allCompletedAt = Number(row.AllCompletedAt);

    return {
      batchRunId: row.BatchRunId,
      totalCount: Number(row.TotalCount),
      passCount: Number(row.PassCount),
      failCount: Number(row.FailCount),
      runningCount: Number(row.RunningCount),
      settledCount: Number(row.SettledCount),
      lastRunAt: Number(row.LastRunAt),
      lastUpdatedAt: Number(row.LastUpdatedAt),
      firstCompletedAt: firstCompletedAt > 0 ? firstCompletedAt : null,
      allCompletedAt: allCompletedAt > 0 ? allCompletedAt : null,
    };
  }

  /**
   * IN-tuple dedup for simulation_runs, resolved with lightweight key columns only.
   * @param whereFilters - duplicated here for inner-subquery partition pruning.
   * @see dev/docs/best_practices/clickhouse-queries.md — "Safe Pattern: IN-Tuple Dedup"
   */
  private static simulationRunDedupPredicate(whereFilters: string): string {
    return `AND (TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, UpdatedAt) IN (
      SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
      FROM ${TABLE_NAME}
      WHERE ${whereFilters}
      GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
    )`;
  }

  /**
   * Dedup predicate with `t.`-qualified outer columns (runColumns aliases timestamps).
   * Unqualified columns silently match zero rows instead of erroring.
   */
  private static qualifiedDedupPredicate(whereFilters: string): string {
    return `AND (t.TenantId, t.ScenarioSetId, t.BatchRunId, t.ScenarioRunId, t.UpdatedAt) IN (
      SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
      FROM ${TABLE_NAME}
      WHERE ${whereFilters}
      GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
    )`;
  }

  /**
   * Strips the `t.` qualifier for reuse inside the dedup subquery, which selects
   * from the bare table and has no such alias in scope.
   */
  private static unqualify(clause: string): string {
    return clause.replace(/\bt\./g, "");
  }

  /**
   * Date filters: `whereClause` filters StartedAt for partition pruning (skips cold storage scans).
   * `havingClause` filters max(CreatedAt) post-aggregation for exact edge cases.
   */
  private static buildDateFilter({
    startDate,
    endDate,
  }: {
    startDate?: number;
    endDate?: number;
  }): {
    havingClause: string | null;
    whereClause: string;
    params: Record<string, string>;
  } {
    const havingParts: string[] = [];
    const whereParts: string[] = [];
    const params: Record<string, string> = {};
    if (startDate !== undefined) {
      havingParts.push("toUnixTimestamp64Milli(max(CreatedAt)) >= toUInt64({startDateMs:String})");
      whereParts.push("StartedAt >= fromUnixTimestamp64Milli(toUInt64({startDateMs:String}))");
      params.startDateMs = String(startDate);
    }
    if (endDate !== undefined) {
      havingParts.push("toUnixTimestamp64Milli(max(CreatedAt)) <= toUInt64({endDateMs:String})");
      whereParts.push("StartedAt <= fromUnixTimestamp64Milli(toUInt64({endDateMs:String}))");
      params.endDateMs = String(endDate);
    }
    return {
      havingClause: havingParts.length > 0 ? havingParts.join(" AND ") : null,
      whereClause: whereParts.length > 0 ? `AND ${whereParts.join(" AND ")}` : "",
      params,
    };
  }
}
