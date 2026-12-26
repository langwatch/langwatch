import {
  ClickHouseColumns,
  type ClickHouseQueryClient,
  type RequestedMutation,
} from "@langwatch/clickhouse-client";
import type {
  Projection,
  ProjectionStoreReadContext,
  ProjectionStoreWriteContext,
} from "@langwatch/eventing";
import {
  classifyClickHouseError,
  createTenantId,
  EventUtils,
  SecurityError,
  StoreError,
  ValidationError,
} from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { Temporal, toDate } from "@langwatch/time";

import type {
  ExperimentRunState,
  ExperimentRunStateData,
} from "../../eventing/experiment-run-state.projection.ts";
import {
  makeExperimentRunKey,
  parseExperimentRunKey,
} from "../../rules/experiment-run-key.rules.ts";
import type { ExperimentClickHouseRepository } from "../experiment-clickhouse.repository.ts";
import type { ExperimentRunStateRepository } from "../experiment-run-state.repository.ts";

/**
 * The `DateTime64(3)` columns. The ClickHouse client serialises a `Date`; an
 * instant serialises to `{}`, so the conversion happens here and nowhere above.
 */
type ClickHouseDateTime = ReturnType<typeof toDate>;

/** Epoch millis as the `Date` the ClickHouse client binds to a `DateTime64(3)`. */
function clickHouseDateTime(epochMs: number): ClickHouseDateTime {
  return toDate(Temporal.Instant.fromEpochMilliseconds(epochMs));
}

const TABLE_NAME = "experiment_runs" as const;

/** Goose 00105's columns, with the default each reads as until it lands (NO-HOLDS). */
const EXPECTED_RESULTS_COLUMNS = {
  ExpectedTargetResults: "CAST(NULL AS Nullable(UInt32))",
  ExpectedEvaluatorResults: "CAST(NULL AS Nullable(UInt32))",
} as const;

/** Goose 00125's column, with the default it reads as until it lands (NO-HOLDS). */
const CONCURRENCY_COLUMNS = {
  Concurrency: "CAST(NULL AS Nullable(UInt16))",
} as const;

const logger = createLogger("langwatch:experiment-run-processing:run-state-repository");

type WithDateWrites<T, K extends keyof T> = {
  [P in keyof T]: P extends K
    ? T[P] extends number
      ? ClickHouseDateTime
      : T[P] extends number | null
        ? ClickHouseDateTime | null
        : T[P]
    : T[P];
};

interface ClickHouseExperimentRunRecord {
  ProjectionId: string;
  TenantId: string;
  RunId: string;
  ExperimentId: string;
  WorkflowVersionId: string | null;
  Version: string;
  Total: number;
  Progress: number;
  CompletedCount: number;
  FailedCount: number;
  TotalCost: number | null;
  TotalDurationMs: string | null;
  AvgScoreBps: number | null;
  PassRateBps: number | null;
  Targets: string;
  CreatedAt: number;
  UpdatedAt: number;
  StartedAt: number | null;
  FinishedAt: number | null;
  StoppedAt: number | null;
  ExpectedTargetResults: number | null;
  ExpectedEvaluatorResults: number | null;
  Concurrency: number | null;
  LastProcessedEventId: string;
  TotalScoreSum: number;
  ScoreCount: number;
  PassedCount: number;
  GradedCount: number;
  LastEventOccurredAt: number;
  _retention_days: number;
}

type ClickHouseExperimentRunWriteRecord = WithDateWrites<
  ClickHouseExperimentRunRecord,
  "CreatedAt" | "UpdatedAt" | "StartedAt" | "FinishedAt" | "StoppedAt" | "LastEventOccurredAt"
>;

export class ClickHouseExperimentRunStateRepository<
  ProjectionType extends Projection = Projection,
> implements ExperimentRunStateRepository<ProjectionType> {
  private constructor(
    private readonly clickhouse: ExperimentClickHouseRepository,
    private readonly defaultRetentionDays: () => number,
    private readonly erasureClient: ClickHouseQueryClient | undefined,
  ) {}

  static create<ProjectionType extends Projection = Projection>(options: {
    clickhouse: ExperimentClickHouseRepository;
    defaultRetentionDays: () => number;
    /** The routed client a GDPR erase deletes through (ADR-217); absent, a delete throws. */
    erasureClient?: ClickHouseQueryClient;
  }): ClickHouseExperimentRunStateRepository<ProjectionType> {
    return new ClickHouseExperimentRunStateRepository<ProjectionType>(
      options.clickhouse,
      options.defaultRetentionDays,
      options.erasureClient,
    );
  }

  /** The delete of one run's row, as one erasure sends it. */
  static deleteOf({
    tenantId,
    aggregateId,
    erasureId,
  }: {
    tenantId: string;
    aggregateId: string;
    erasureId: string;
  }): RequestedMutation {
    const { experimentId, runId } = parseExperimentRunKey(aggregateId);
    return {
      tenantId,
      table: TABLE_NAME,
      change: "DELETE",
      where:
        "TenantId = {tenantId:String} AND RunId = {runId:String} " +
        "AND ExperimentId = {experimentId:String}",
      params: { tenantId, runId, experimentId },
      requestId: erasureId,
    };
  }

  /** Every version of the run's row goes; the id indexes hold ids and times, and stay. */
  async deleteProjection(
    aggregateId: string,
    context: ProjectionStoreWriteContext & { erasureId: string },
  ): Promise<void> {
    EventUtils.validateTenantId(context, "ClickHouseExperimentRunStateRepository.deleteProjection");
    if (!this.erasureClient) {
      throw new Error("The experiment run state repository was built without its routed client");
    }
    const { tenantId, erasureId } = context;
    await this.erasureClient.mutateOnce({
      mutations: [
        ClickHouseExperimentRunStateRepository.deleteOf({ tenantId, aggregateId, erasureId }),
      ],
    });
  }

  private mapClickHouseRecordToProjectionData(
    record: ClickHouseExperimentRunRecord,
  ): ExperimentRunStateData {
    return {
      RunId: record.RunId,
      ExperimentId: record.ExperimentId,
      WorkflowVersionId: record.WorkflowVersionId,
      Total: record.Total,
      Progress: record.Progress,
      CompletedCount: record.CompletedCount,
      FailedCount: record.FailedCount,
      TotalCost: record.TotalCost,
      TotalDurationMs: record.TotalDurationMs ? parseInt(record.TotalDurationMs, 10) : null,
      AvgScoreBps: record.AvgScoreBps,
      PassRateBps: record.PassRateBps,
      Targets: record.Targets,
      CreatedAt: Number(record.CreatedAt),
      UpdatedAt: Number(record.UpdatedAt),
      StartedAt: record.StartedAt === null ? null : Number(record.StartedAt),
      FinishedAt: record.FinishedAt === null ? null : Number(record.FinishedAt),
      StoppedAt: record.StoppedAt === null ? null : Number(record.StoppedAt),
      ExpectedTargetResults: record.ExpectedTargetResults ?? null,
      ExpectedEvaluatorResults: record.ExpectedEvaluatorResults ?? null,
      Concurrency: record.Concurrency ?? null,
      TotalScoreSum: record.TotalScoreSum ?? 0,
      ScoreCount: record.ScoreCount ?? 0,
      PassedCount: record.PassedCount ?? 0,
      GradedCount: record.GradedCount ?? 0,
      LastEventOccurredAt: Number(record.LastEventOccurredAt ?? 0),
      TraceMetrics: {},
    };
  }

  private mapProjectionDataToClickHouseRecord({
    data,
    tenantId,
    projectionId,
    projectionVersion,
    lastProcessedEventId,
    runId,
  }: {
    data: ExperimentRunStateData;
    tenantId: string;
    projectionId: string;
    projectionVersion: string;
    lastProcessedEventId: string;
    runId: string;
  }): ClickHouseExperimentRunWriteRecord {
    return {
      ProjectionId: projectionId,
      TenantId: tenantId,
      RunId: data.RunId || runId,
      ExperimentId: data.ExperimentId,
      WorkflowVersionId: data.WorkflowVersionId,
      Version: projectionVersion,
      Total: data.Total,
      Progress: data.Progress,
      CompletedCount: data.CompletedCount,
      FailedCount: data.FailedCount,
      TotalCost: data.TotalCost,
      TotalDurationMs: data.TotalDurationMs?.toString() ?? null,
      AvgScoreBps: data.AvgScoreBps,
      PassRateBps: data.PassRateBps,
      Targets: data.Targets,
      CreatedAt: clickHouseDateTime(data.CreatedAt),
      UpdatedAt: clickHouseDateTime(data.UpdatedAt),
      StartedAt: clickHouseDateTime(data.StartedAt ?? data.CreatedAt),
      FinishedAt: data.FinishedAt != null ? clickHouseDateTime(data.FinishedAt) : null,
      StoppedAt: data.StoppedAt != null ? clickHouseDateTime(data.StoppedAt) : null,
      ExpectedTargetResults: data.ExpectedTargetResults ?? null,
      ExpectedEvaluatorResults: data.ExpectedEvaluatorResults ?? null,
      Concurrency: data.Concurrency ?? null,
      LastProcessedEventId: lastProcessedEventId,
      TotalScoreSum: data.TotalScoreSum,
      ScoreCount: data.ScoreCount,
      PassedCount: data.PassedCount,
      GradedCount: data.GradedCount,
      LastEventOccurredAt: clickHouseDateTime(data.LastEventOccurredAt ?? 0),
      // Placeholder; storeProjection / storeProjectionBatch overwrite this with
      // the resolved retention (platform default when the tenant has none).
      _retention_days: this.defaultRetentionDays(),
    };
  }

  async findProjection(
    aggregateId: string,
    context: ProjectionStoreReadContext,
  ): Promise<ProjectionType | null> {
    EventUtils.validateTenantId(context, "ClickHouseExperimentRunStateRepository.findProjection");

    // aggregateId is the composite key (experimentId:runId) — parse to raw values
    const { experimentId, runId } = parseExperimentRunKey(String(aggregateId));

    try {
      const client = await this.clickhouse.resolveClient(context.tenantId);
      const input = { table: TABLE_NAME, alias: "t", columns: EXPECTED_RESULTS_COLUMNS };
      const expected = (await client.select?.(input)) ?? ClickHouseColumns.named(input);
      const concurrencyInput = { table: TABLE_NAME, alias: "t", columns: CONCURRENCY_COLUMNS };
      const concurrency =
        (await client.select?.(concurrencyInput)) ?? ClickHouseColumns.named(concurrencyInput);
      // IN-tuple dedup over the ReplacingMergeTree (see
      // dev/docs/best_practices/clickhouse-queries.md). UpdatedAt is referenced via
      // table alias because it's also projected as `toUnixTimestamp64Milli(...) AS
      // UpdatedAt` — without the alias the IN-tuple comparison resolves to the
      // projected UInt64 instead of the raw DateTime64.
      const result = await client.query({
        query: `
          SELECT
            t.ProjectionId AS ProjectionId, t.TenantId AS TenantId,
            t.RunId AS RunId, t.ExperimentId AS ExperimentId,
            t.WorkflowVersionId AS WorkflowVersionId, t.Version AS Version,
            t.Total AS Total, t.Progress AS Progress,
            t.CompletedCount AS CompletedCount, t.FailedCount AS FailedCount,
            t.TotalCost AS TotalCost,
            toString(t.TotalDurationMs) AS TotalDurationMs,
            t.AvgScoreBps AS AvgScoreBps, t.PassRateBps AS PassRateBps,
            t.Targets AS Targets,
            toUnixTimestamp64Milli(t.CreatedAt) AS CreatedAt,
            toUnixTimestamp64Milli(t.UpdatedAt) AS UpdatedAt,
            toUnixTimestamp64Milli(t.StartedAt) AS StartedAt,
            toUnixTimestamp64Milli(t.FinishedAt) AS FinishedAt,
            toUnixTimestamp64Milli(t.StoppedAt) AS StoppedAt,
            ${expected},
            ${concurrency},
            t.LastProcessedEventId AS LastProcessedEventId,
            t.TotalScoreSum AS TotalScoreSum, t.ScoreCount AS ScoreCount,
            t.PassedCount AS PassedCount, t.GradedCount AS GradedCount,
            toUnixTimestamp64Milli(t.LastEventOccurredAt) AS LastEventOccurredAt
          FROM ${TABLE_NAME} AS t
          WHERE t.TenantId = {tenantId:String}
            AND t.RunId = {runId:String}
            AND t.ExperimentId = {experimentId:String}
            {{idBound:experiment_runs.RunId:runId:t}}
            AND (t.TenantId, t.RunId, t.ExperimentId, t.UpdatedAt) IN (
              SELECT TenantId, RunId, ExperimentId, max(UpdatedAt)
              FROM ${TABLE_NAME}
              WHERE TenantId = {tenantId:String}
                AND RunId = {runId:String}
                AND ExperimentId = {experimentId:String}
                {{idBound:experiment_runs.RunId:runId}}
              GROUP BY TenantId, RunId, ExperimentId
            )
          LIMIT 1
        `,
        query_params: { tenantId: context.tenantId, runId, experimentId },
        format: "JSONEachRow",
        idBound: { fallback: "unbounded" },
      });
      const rows = await result.json<ClickHouseExperimentRunRecord>();
      const row = rows[0];
      if (!row) return null;

      const projection: ExperimentRunState = {
        id: row.ProjectionId,
        aggregateId: makeExperimentRunKey(experimentId, runId),
        tenantId: createTenantId(context.tenantId),
        version: row.Version,
        data: this.mapClickHouseRecordToProjectionData(row),
      };

      return projection as ProjectionType;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(
        { runId, tenantId: context.tenantId, error },
        "Failed to get projection from ClickHouse",
      );
      throw new StoreError({
        operation: "findProjection",
        store: "ClickHouseExperimentRunStateRepository",
        message: `Failed to get projection for run ${runId}: ${errorMessage}`,
        category: classifyClickHouseError(error),
        context: { runId },
        cause: error,
      });
    }
  }

  async storeProjection(
    projection: ProjectionType,
    context: ProjectionStoreWriteContext,
  ): Promise<void> {
    EventUtils.validateTenantId(context, "ClickHouseExperimentRunStateRepository.storeProjection");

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
      const client = await this.clickhouse.resolveClient(context.tenantId);
      const { runId } = parseExperimentRunKey(String(projection.aggregateId));
      const projectionRecord = this.mapProjectionDataToClickHouseRecord({
        data: projection.data as ExperimentRunStateData,
        tenantId: String(context.tenantId),
        projectionId: projection.id,
        projectionVersion: projection.version,
        lastProcessedEventId: projection.id,
        runId,
      });

      const retentionPolicy = context.metadata?.retentionPolicy as
        | { experiments?: number | null }
        | undefined;
      projectionRecord._retention_days =
        retentionPolicy?.experiments ?? this.defaultRetentionDays();

      await client.insert({
        table: TABLE_NAME,
        values: [projectionRecord],
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(
        {
          tenantId: context.tenantId,
          runId: String(projection.aggregateId),
          projectionId: projection.id,
          error,
        },
        "Failed to store projection in ClickHouse",
      );
      throw new StoreError({
        operation: "storeProjection",
        store: "ClickHouseExperimentRunStateRepository",
        message: `Failed to store projection ${projection.id} for run ${projection.aggregateId}: ${errorMessage}`,
        category: classifyClickHouseError(error),
        context: { projectionId: projection.id, runId: String(projection.aggregateId) },
        cause: error,
      });
    }
  }

  async storeProjectionBatch(
    projections: ProjectionType[],
    context: ProjectionStoreWriteContext,
  ): Promise<void> {
    if (projections.length === 0) return;

    EventUtils.validateTenantId(
      context,
      "ClickHouseExperimentRunStateRepository.storeProjectionBatch",
    );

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
      const retentionPolicy = context.metadata?.retentionPolicy as
        | { experiments?: number | null }
        | undefined;
      const retentionDays = retentionPolicy?.experiments ?? this.defaultRetentionDays();
      const records = projections.map((projection) => {
        const { runId } = parseExperimentRunKey(String(projection.aggregateId));
        const record = this.mapProjectionDataToClickHouseRecord({
          data: projection.data as ExperimentRunStateData,
          tenantId: String(context.tenantId),
          projectionId: projection.id,
          projectionVersion: projection.version,
          lastProcessedEventId: projection.id,
          runId,
        });
        record._retention_days = retentionDays;
        return record;
      });

      const client = await this.clickhouse.resolveClient(context.tenantId);
      await client.insert({
        table: TABLE_NAME,
        values: records,
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(
        {
          tenantId: context.tenantId,
          count: projections.length,
          error,
        },
        "Failed to batch store projections in ClickHouse",
      );
      throw new StoreError({
        operation: "storeProjectionBatch",
        store: "ClickHouseExperimentRunStateRepository",
        message: `Failed to batch store ${projections.length} projections: ${errorMessage}`,
        category: classifyClickHouseError(error),
        context: { count: projections.length },
        cause: error,
      });
    }
  }
}
