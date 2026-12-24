import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  classifyClickHouseError,
  createTenantId,
  EventUtils,
  SecurityError,
  StoreError,
  ValidationError,
  type Projection,
  type ProjectionStore,
  type ProjectionStoreReadContext,
  type ProjectionStoreWriteContext,
} from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { suiteRunStateDataSchema, type SuiteRunStateData } from "@langwatch/suite-contract";

import { OPEN_SUITE_RUN_STATUSES } from "#rules/suite-run-open.rules";

type SuiteRunClickHouseRepositoryOptions = {
  /**
   * The process's one ClickHouse client. It routes each statement to the
   * server its tenant belongs on, so this repository holds no per-tenant
   * client and cannot obtain an unscoped one.
   */
  clickhouse: ClickHouseQueryClient;
  /** Read at write time: the owner answers only once the process is running. */
  defaultRetentionDays: () => number;
};

const TABLE_NAME = "suite_runs" as const;
const logger = createLogger("langwatch:suite-run-processing:run-state-repository");

/** Reads the latest event-sourced Suite run rows, before background merges. */
export class ClickHouseSuiteRunRepository implements ProjectionStore<
  Projection<SuiteRunStateData>
> {
  static create(options: SuiteRunClickHouseRepositoryOptions): ClickHouseSuiteRunRepository {
    return new ClickHouseSuiteRunRepository(options);
  }

  private constructor(private readonly options: SuiteRunClickHouseRepositoryOptions) {}

  async findProjection(
    aggregateId: string,
    context: ProjectionStoreReadContext,
  ): Promise<Projection<SuiteRunStateData> | null> {
    EventUtils.validateTenantId(context, "SuiteRunStateRepositoryClickHouse.findProjection");
    try {
      const tenantId = String(context.tenantId);
      const { rows } = await this.options.clickhouse.query<Record<string, unknown>>({
        tenantId,
        sql: ClickHouseSuiteRunRepository.projectionQuery(),
        params: { tenantId, batchRunId: aggregateId },
        table: TABLE_NAME,
        kind: "read",
        idBound: { fallback: "unbounded" },
      });
      const row = rows[0];
      if (!row) return null;
      return {
        id: String(row.ProjectionId),
        aggregateId,
        tenantId: createTenantId(String(context.tenantId)),
        version: String(row.Version),
        data: ClickHouseSuiteRunRepository.mapRowToState(row),
      };
    } catch (error) {
      throw this.storeError({
        operation: "findProjection",
        message: `Failed to get projection for batch run ${aggregateId}`,
        context: { batchRunId: aggregateId },
        logContext: { batchRunId: aggregateId, tenantId: context.tenantId },
        logMessage: "Failed to get projection from ClickHouse",
        error,
      });
    }
  }

  /** One tenant's suite runs still open, the latest row of each batch run. */
  async findOpenRuns({ tenantId }: { tenantId: string }): Promise<SuiteRunStateData[]> {
    const { rows } = await this.options.clickhouse.query<Record<string, unknown>>({
      tenantId,
      sql: ClickHouseSuiteRunRepository.latestRunsQuery({
        rowFilter: "t.Status IN {statuses:Array(String)}",
        batchFilter: "",
      }),
      params: { tenantId, statuses: [...OPEN_SUITE_RUN_STATUSES] },
      table: TABLE_NAME,
      kind: "read",
      // A run started in any week can still be open, so the sweep has no lower time bound.
      SKIP_COLD_SCAN_CHECK: true,
    });
    return rows.map((row) => ClickHouseSuiteRunRepository.mapRowToState(row));
  }

  /** One scenario set's open suite runs started since `startedAfterMs`, the latest row of each. */
  async findOpenRunsOfSet({
    tenantId,
    scenarioSetId,
    startedAfterMs,
  }: {
    tenantId: string;
    scenarioSetId: string;
    startedAfterMs: number;
  }): Promise<SuiteRunStateData[]> {
    const since = "fromUnixTimestamp64Milli({startedAfterMs:Int64})";
    const { rows } = await this.options.clickhouse.query<Record<string, unknown>>({
      tenantId,
      sql: ClickHouseSuiteRunRepository.latestRunsQuery({
        rowFilter: `t.Status IN {statuses:Array(String)} AND t.ScenarioSetId = {scenarioSetId:String} AND t.StartedAt >= ${since}`,
        batchFilter: `AND ScenarioSetId = {scenarioSetId:String} AND StartedAt >= ${since}`,
      }),
      params: {
        tenantId,
        scenarioSetId,
        startedAfterMs,
        statuses: [...OPEN_SUITE_RUN_STATUSES],
      },
      table: TABLE_NAME,
      kind: "read",
    });
    return rows.map((row) => ClickHouseSuiteRunRepository.mapRowToState(row));
  }

  async findRunsOfBatches({
    tenantId,
    batchRunIds,
  }: {
    tenantId: string;
    batchRunIds: readonly string[];
  }): Promise<SuiteRunStateData[]> {
    if (batchRunIds.length === 0) return [];
    const batchFilter = "BatchRunId IN {batchRunIds:Array(String)}";
    const { rows } = await this.options.clickhouse.query<Record<string, unknown>>({
      tenantId,
      sql: ClickHouseSuiteRunRepository.latestRunsQuery({
        rowFilter: `t.${batchFilter} {{idBound:suite_runs.BatchRunId:batchRunIds:t}}`,
        batchFilter: `AND ${batchFilter} {{idBound:suite_runs.BatchRunId:batchRunIds}}`,
      }),
      params: { tenantId, batchRunIds: [...batchRunIds] },
      table: TABLE_NAME,
      kind: "read",
      // The id index bounds each batch to the weeks it ran in.
      idBound: { fallback: "unbounded" },
    });
    return rows.map((row) => ClickHouseSuiteRunRepository.mapRowToState(row));
  }

  async storeProjection(
    projection: Projection<SuiteRunStateData>,
    context: ProjectionStoreWriteContext,
  ): Promise<void> {
    EventUtils.validateTenantId(context, "SuiteRunStateRepositoryClickHouse.storeProjection");
    if (!EventUtils.isValidProjection(projection)) {
      throw new ValidationError({
        reason:
          "Invalid projection: projection must have id, aggregateId, tenantId, version, and data",
        field: "projection",
        value: projection,
      });
    }
    if (projection.tenantId !== context.tenantId) {
      throw new SecurityError({
        operation: "storeProjection",
        message: `Projection has tenantId '${projection.tenantId}' that does not match context tenantId '${context.tenantId}'`,
        tenantId: projection.tenantId,
        context: { contextTenantId: context.tenantId },
      });
    }
    try {
      await this.options.clickhouse.insert({
        tenantId: String(context.tenantId),
        table: TABLE_NAME,
        rows: [
          ClickHouseSuiteRunRepository.mapProjectionToRow(
            projection,
            context,
            this.options.defaultRetentionDays(),
          ),
        ],
        settings: { async_insert: 1, wait_for_async_insert: 0 },
      });
    } catch (error) {
      throw this.storeError({
        operation: "storeProjection",
        message: `Failed to store projection ${projection.id} for batch run ${projection.aggregateId}`,
        context: { projectionId: projection.id, batchRunId: projection.aggregateId },
        logContext: {
          tenantId: context.tenantId,
          batchRunId: String(projection.aggregateId),
          projectionId: projection.id,
        },
        logMessage: "Failed to store projection in ClickHouse",
        error,
      });
    }
  }

  async storeProjectionBatch(
    projections: Projection<SuiteRunStateData>[],
    context: ProjectionStoreWriteContext,
  ): Promise<void> {
    if (projections.length === 0) return;
    EventUtils.validateTenantId(context, "SuiteRunStateRepositoryClickHouse.storeProjectionBatch");
    for (const projection of projections) {
      if (projection.tenantId !== context.tenantId) {
        throw new SecurityError({
          operation: "storeProjectionBatch",
          message: `Projection has tenantId '${projection.tenantId}' that does not match context tenantId '${context.tenantId}'`,
          tenantId: projection.tenantId,
          context: { contextTenantId: context.tenantId },
        });
      }
    }
    try {
      await this.options.clickhouse.insert({
        tenantId: String(context.tenantId),
        table: TABLE_NAME,
        rows: projections.map((projection) =>
          ClickHouseSuiteRunRepository.mapProjectionToRow(
            projection,
            context,
            this.options.defaultRetentionDays(),
          ),
        ),
        settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    } catch (error) {
      throw this.storeError({
        operation: "storeProjectionBatch",
        message: `Failed to batch store ${projections.length} projections`,
        context: { count: projections.length },
        logContext: { tenantId: context.tenantId, count: projections.length },
        logMessage: "Failed to batch store suite projections in ClickHouse",
        error,
      });
    }
  }

  private storeError(input: {
    operation: string;
    message: string;
    context: Record<string, unknown>;
    logContext: Record<string, unknown>;
    logMessage: string;
    error: unknown;
  }): StoreError {
    const errorMessage = input.error instanceof Error ? input.error.message : String(input.error);
    logger.warn({ ...input.logContext, error: input.error }, input.logMessage);
    return new StoreError({
      operation: input.operation,
      store: "SuiteRunStateRepositoryClickHouse",
      message: `${input.message}: ${errorMessage}`,
      category: classifyClickHouseError(input.error),
      context: input.context,
      cause: input.error,
    });
  }

  private static mapRowToState(row: Record<string, unknown>): SuiteRunStateData {
    return suiteRunStateDataSchema.parse({
      SuiteRunId: String(row.SuiteRunId),
      BatchRunId: String(row.BatchRunId),
      ScenarioSetId: String(row.ScenarioSetId),
      SuiteId: String(row.SuiteId),
      Status: String(row.Status),
      Total: Number(row.Total),
      StartedCount: Number(row.StartedCount),
      CompletedCount: Number(row.CompletedCount),
      FailedCount: Number(row.FailedCount),
      Progress: Number(row.Progress),
      PassRateBps: row.PassRateBps == null ? null : Number(row.PassRateBps),
      PassedCount: Number(row.PassedCount ?? 0),
      GradedCount: Number(row.GradedCount ?? 0),
      HeldBackRuns: ClickHouseSuiteRunRepository.parseHeldBackRuns(row.HeldBackRuns),
      CreatedAt: Number(row.CreatedAt),
      UpdatedAt: Number(row.UpdatedAt),
      LastEventOccurredAt: Number(row.LastEventOccurredAt ?? 0),
      StartedAt: row.StartedAt == null ? null : Number(row.StartedAt),
      FinishedAt: row.FinishedAt == null ? null : Number(row.FinishedAt),
    });
  }

  /** The held-back runs column, JSON; a row written before it carries the column default. */
  private static parseHeldBackRuns(value: unknown): SuiteRunStateData["HeldBackRuns"] {
    if (typeof value !== "string" || value === "") return [];
    return JSON.parse(value);
  }

  /** The latest run row by batch id, bounded by the run id index once ready. */
  private static projectionQuery(): string {
    return `
      SELECT
        t.ProjectionId AS ProjectionId, t.TenantId AS TenantId,
        t.Version AS Version, t.SuiteRunId AS SuiteRunId,
        t.BatchRunId AS BatchRunId, t.ScenarioSetId AS ScenarioSetId,
        t.SuiteId AS SuiteId, t.Status AS Status, t.Total AS Total,
        t.StartedCount AS StartedCount, t.CompletedCount AS CompletedCount,
        t.FailedCount AS FailedCount, t.Progress AS Progress,
        t.PassRateBps AS PassRateBps, t.PassedCount AS PassedCount,
        t.GradedCount AS GradedCount, t.HeldBackRuns AS HeldBackRuns,
        toUnixTimestamp64Milli(t.CreatedAt) AS CreatedAt,
        toUnixTimestamp64Milli(t.UpdatedAt) AS UpdatedAt,
        toUnixTimestamp64Milli(t.LastEventOccurredAt) AS LastEventOccurredAt,
        toUnixTimestamp64Milli(t.StartedAt) AS StartedAt,
        toUnixTimestamp64Milli(t.FinishedAt) AS FinishedAt
      FROM suite_runs AS t
      WHERE t.TenantId = {tenantId:String}
        AND t.BatchRunId = {batchRunId:String}
        {{idBound:suite_runs.BatchRunId:batchRunId:t}}
        AND (t.TenantId, t.BatchRunId, t.UpdatedAt) IN (
          SELECT TenantId, BatchRunId, max(UpdatedAt)
          FROM suite_runs
          WHERE TenantId = {tenantId:String}
            AND BatchRunId = {batchRunId:String}
            {{idBound:suite_runs.BatchRunId:batchRunId}}
          GROUP BY TenantId, BatchRunId
        )
      LIMIT 1
    `;
  }

  /** Each matching suite run's latest row; `batchFilter` narrows the dedup scan too. */
  private static latestRunsQuery({
    rowFilter,
    batchFilter,
  }: {
    rowFilter: string;
    batchFilter: string;
  }): string {
    return `
      SELECT
        t.SuiteRunId AS SuiteRunId, t.BatchRunId AS BatchRunId,
        t.ScenarioSetId AS ScenarioSetId, t.SuiteId AS SuiteId, t.Status AS Status,
        t.Total AS Total, t.StartedCount AS StartedCount,
        t.CompletedCount AS CompletedCount, t.FailedCount AS FailedCount,
        t.Progress AS Progress, t.PassRateBps AS PassRateBps,
        t.PassedCount AS PassedCount, t.GradedCount AS GradedCount,
        t.HeldBackRuns AS HeldBackRuns,
        toUnixTimestamp64Milli(t.CreatedAt) AS CreatedAt,
        toUnixTimestamp64Milli(t.UpdatedAt) AS UpdatedAt,
        toUnixTimestamp64Milli(t.LastEventOccurredAt) AS LastEventOccurredAt,
        toUnixTimestamp64Milli(t.StartedAt) AS StartedAt,
        toUnixTimestamp64Milli(t.FinishedAt) AS FinishedAt
      FROM suite_runs AS t
      WHERE t.TenantId = {tenantId:String}
        AND (t.TenantId, t.BatchRunId, t.UpdatedAt) IN (
          SELECT TenantId, BatchRunId, max(UpdatedAt)
          FROM suite_runs
          WHERE TenantId = {tenantId:String} ${batchFilter}
          GROUP BY TenantId, BatchRunId
        )
        AND ${rowFilter}
      ORDER BY t.BatchRunId
      LIMIT 1 BY t.BatchRunId
    `;
  }

  private static mapProjectionToRow(
    projection: Projection<SuiteRunStateData>,
    context: ProjectionStoreWriteContext,
    defaultRetentionDays: number,
  ): Record<string, unknown> {
    const data = projection.data;
    return {
      ProjectionId: projection.id,
      TenantId: context.tenantId,
      SuiteRunId: data.SuiteRunId || projection.id,
      BatchRunId: data.BatchRunId,
      ScenarioSetId: data.ScenarioSetId,
      SuiteId: data.SuiteId,
      Version: projection.version,
      Status: data.Status,
      Total: data.Total,
      StartedCount: data.StartedCount,
      CompletedCount: data.CompletedCount,
      FailedCount: data.FailedCount,
      Progress: data.Progress,
      PassRateBps: data.PassRateBps,
      PassedCount: data.PassedCount,
      GradedCount: data.GradedCount,
      HeldBackRuns: JSON.stringify(data.HeldBackRuns ?? []),
      CreatedAt: new Date(data.CreatedAt),
      UpdatedAt: new Date(data.UpdatedAt),
      StartedAt: new Date(data.StartedAt ?? data.CreatedAt),
      FinishedAt: data.FinishedAt == null ? null : new Date(data.FinishedAt),
      LastEventOccurredAt: new Date(data.LastEventOccurredAt || 0),
      _retention_days: ClickHouseSuiteRunRepository.retentionDaysFromContext(
        context,
        defaultRetentionDays,
      ),
    };
  }

  private static retentionDaysFromContext(
    context: ProjectionStoreWriteContext,
    defaultRetentionDays: number,
  ): number {
    const policy = context.metadata?.retentionPolicy;
    if (typeof policy === "object" && policy !== null && "scenarios" in policy) {
      const scenarios = policy.scenarios;
      if (typeof scenarios === "number") return scenarios;
    }
    return defaultRetentionDays;
  }
}
