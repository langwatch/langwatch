import type { ClickHouseQueryClient, QueryRequest } from "@langwatch/clickhouse-client";
import { Temporal } from "@langwatch/time";

import { runSizeWindowOf } from "../../rules/experiment-run-size.rules.ts";
import { PLATFORM_METADATA_PREFIX } from "../../rules/experiment-run-stored-target.rules.ts";
import {
  ExperimentRunSizeRepository,
  type ExperimentRunCount,
  type ExperimentRunRead,
  type ExperimentRunResultSize,
  type ExperimentRunTargetSize,
  type ExperimentRunTimes,
} from "../experiment-run-size.repository.ts";

/** Each read stops at these; whole cells are scanned to measure them, so grouping spills early. */
const READ_LIMITS = {
  max_threads: 2,
  max_memory_usage: 1_000_000_000,
  max_bytes_before_external_group_by: 300_000_000,
  // A limit passed while rows are sent would otherwise arrive as a row of the answer.
  wait_end_of_query: 1 as const,
};
const MAX_BYTES_TO_READ = 4_000_000_000;

/** ClickHouse past a read's time (159, 160), bytes (307) or memory (241) limit. */
const LIMIT_ERROR = /TIMEOUT_EXCEEDED|TOO_SLOW|TOO_MANY_BYTES|MEMORY_LIMIT_EXCEEDED/;
const LIMIT_CODES = new Set(["159", "160", "241", "307"]);

type NumberText = number | string;
type CountRow = {
  experimentId: string;
  runs: NumberText;
  unfinishedRuns: NumberText;
  lastRunAt: NumberText;
  lastRunAtAsOf: NumberText;
  lastUnfinishedUpdateAt: NumberText;
};
type TimesRow = {
  experimentId: string;
  runId: string;
  createdAt: NumberText;
  updatedAt: NumberText;
  finishedAt: NumberText | null;
  stoppedAt: NumberText | null;
};
type TargetSizeRow = {
  runId: string;
  targets: NumberText;
  metadataKeys: NumberText;
  targetsBytes: NumberText;
};
type ResultSizeRow = {
  runId: string;
  rows: NumberText;
  targets: NumberText;
  evaluators: NumberText;
  items: NumberText;
  itemsBytes: NumberText;
  biggestCellBytes: NumberText;
};

/** Run sizes computed in ClickHouse: lengths and counts leave it, never a stored value. */
export class ClickHouseExperimentRunSizeRepository extends ExperimentRunSizeRepository {
  static create(
    clickhouse: ClickHouseQueryClient,
    { maxBytesToRead = MAX_BYTES_TO_READ }: { maxBytesToRead?: number } = {},
  ): ClickHouseExperimentRunSizeRepository {
    return new ClickHouseExperimentRunSizeRepository(clickhouse, maxBytesToRead);
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly maxBytesToRead: number,
  ) {
    super();
  }

  async findCounts({
    projectId,
    experimentIds,
    asOfMs,
    timeoutMs,
  }: {
    projectId: string;
    experimentIds: readonly string[];
    asOfMs: number;
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunCount>> {
    if (experimentIds.length === 0) return { capped: false, rows: [] };
    return this.read<CountRow, ExperimentRunCount>({
      timeoutMs,
      request: {
        tenantId: projectId,
        sql: `
        SELECT
          ExperimentId AS experimentId,
          count() AS runs,
          countIf(latest.2 = 0) AS unfinishedRuns,
          max(latest.1) AS lastRunAt,
          maxIf(latest.1, latest.1 <= {asOfMs:Int64}) AS lastRunAtAsOf,
          maxIf(lastWriteAt, latest.2 = 0) AS lastUnfinishedUpdateAt
        FROM (
          SELECT
            ExperimentId,
            RunId,
            toUnixTimestamp64Milli(max(UpdatedAt)) AS lastWriteAt,
            argMax(
              tuple(
                toUnixTimestamp64Milli(CreatedAt),
                toUInt8(isNotNull(FinishedAt) OR isNotNull(StoppedAt))
              ),
              UpdatedAt
            ) AS latest
          FROM experiment_runs
          WHERE TenantId = {tenantId:String}
            AND ExperimentId IN ({experimentIds:Array(String)})
            {{idBound:experiment_runs.ExperimentId:experimentIds}}
          GROUP BY ExperimentId, RunId
        )
        GROUP BY ExperimentId
      `,
        params: { tenantId: projectId, experimentIds: [...experimentIds], asOfMs },
        idBound: { fallback: "unbounded" },
      },
      rowOf: (row) => ({
        experimentId: row.experimentId,
        runs: Number(row.runs),
        unfinishedRuns: Number(row.unfinishedRuns),
        lastRunAt: Number(row.lastRunAt),
        lastRunAtAsOf: Number(row.lastRunAtAsOf),
        ...(Number(row.unfinishedRuns) > 0
          ? { lastUnfinishedUpdateAt: Number(row.lastUnfinishedUpdateAt) }
          : {}),
      }),
    });
  }

  async findNewestRuns({
    projectId,
    experimentIds,
    perExperiment,
    timeoutMs,
  }: {
    projectId: string;
    experimentIds: readonly string[];
    perExperiment: number;
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunTimes>> {
    if (experimentIds.length === 0) return { capped: false, rows: [] };
    return this.read<TimesRow, ExperimentRunTimes>({
      timeoutMs,
      request: {
        tenantId: projectId,
        sql: `
        SELECT
          ExperimentId AS experimentId,
          RunId AS runId,
          latest.1 AS createdAt,
          toUnixTimestamp64Milli(max(UpdatedAt)) AS updatedAt,
          argMax(
            tuple(
              toUnixTimestamp64Milli(CreatedAt),
              toUnixTimestamp64Milli(FinishedAt),
              toUnixTimestamp64Milli(StoppedAt)
            ),
            UpdatedAt
          ) AS latest,
          latest.2 AS finishedAt,
          latest.3 AS stoppedAt
        FROM experiment_runs
        WHERE TenantId = {tenantId:String}
          AND ExperimentId IN ({experimentIds:Array(String)})
          {{idBound:experiment_runs.ExperimentId:experimentIds}}
        GROUP BY ExperimentId, RunId
        ORDER BY createdAt DESC, runId ASC
        LIMIT {perExperiment:UInt32} BY experimentId
      `,
        params: { tenantId: projectId, experimentIds: [...experimentIds], perExperiment },
        idBound: { fallback: "unbounded" },
      },
      rowOf: (row) => ({
        experimentId: row.experimentId,
        runId: row.runId,
        createdAt: Number(row.createdAt),
        updatedAt: Number(row.updatedAt),
        finishedAt: asTime(row.finishedAt),
        stoppedAt: asTime(row.stoppedAt),
      }),
    });
  }

  async findTargetSizes({
    projectId,
    experimentId,
    runs,
    timeoutMs,
  }: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunTargetSize>> {
    if (runs.length === 0) return { capped: false, rows: [] };
    return this.read<TargetSizeRow, ExperimentRunTargetSize>({
      timeoutMs,
      request: {
        tenantId: projectId,
        sql: `
        SELECT
          RunId AS runId,
          argMax(
            tuple(
              ifNull(JSONArrayLength(Targets), 0),
              length(arrayDistinct(arrayFilter(
                key -> NOT startsWith(key, {platformPrefix:String}),
                arrayFlatten(arrayMap(
                  target -> JSONExtractKeys(target, 'metadata'),
                  JSONExtractArrayRaw(Targets)
                ))
              ))),
              length(Targets)
            ),
            UpdatedAt
          ) AS latest,
          latest.1 AS targets,
          latest.2 AS metadataKeys,
          latest.3 AS targetsBytes
        FROM experiment_runs
        WHERE TenantId = {tenantId:String}
          AND RunId IN ({runIds:Array(String)})
          AND ExperimentId = {experimentId:String}
          AND toUnixTimestamp64Milli(UpdatedAt) >= transform(
            RunId, {runIds:Array(String)}, {pickedWrites:Array(Int64)}, toInt64(0)
          )
        GROUP BY RunId
      `,
        params: {
          tenantId: projectId,
          experimentId,
          runIds: runs.map((run) => run.runId),
          pickedWrites: runs.map((run) => run.updatedAt),
          platformPrefix: PLATFORM_METADATA_PREFIX,
        },
      },
      rowOf: (row) => ({
        runId: row.runId,
        targets: Number(row.targets),
        metadataKeys: Number(row.metadataKeys),
        targetsBytes: Number(row.targetsBytes),
      }),
    });
  }

  /**
   * Measured by the lengths of the stored values. `_size_bytes` adds each column's overhead and
   * other columns, lacks the domain error, and reads the same columns on parts older than it.
   */
  async findResultSizes({
    projectId,
    experimentId,
    runs,
    timeoutMs,
  }: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunResultSize>> {
    if (runs.length === 0) return { capped: false, rows: [] };
    const windows = runs.map(runSizeWindowOf);
    return this.read<ResultSizeRow, ExperimentRunResultSize>({
      timeoutMs,
      request: {
        tenantId: projectId,
        sql: `
        SELECT
          RunId AS runId,
          uniqExact(RowIndex) AS rows,
          uniqExactIf(TargetId, ResultType = 'target') AS targets,
          uniqExactIf(Evaluator, ResultType = 'evaluator') AS evaluators,
          count() AS items,
          sum(sizes.1) AS itemsBytes,
          max(sizes.2) AS biggestCellBytes
        FROM (
          SELECT
            RunId,
            RowIndex,
            TargetId,
            ResultType,
            coalesce(EvaluatorId, '') AS Evaluator,
            argMax(
              tuple(
                length(DatasetEntry)
                  + ifNull(length(Predicted), 0)
                  + ifNull(length(TargetError), 0)
                  + ifNull(length(TargetDomainError), 0)
                  + ifNull(length(Label), 0)
                  + ifNull(length(EvaluationDetails), 0)
                  + ifNull(length(EvaluationInputs), 0),
                greatest(
                  length(DatasetEntry),
                  ifNull(length(Predicted), 0),
                  ifNull(length(TargetError), 0),
                  ifNull(length(TargetDomainError), 0),
                  ifNull(length(Label), 0),
                  ifNull(length(EvaluationDetails), 0),
                  ifNull(length(EvaluationInputs), 0)
                )
              ),
              OccurredAt
            ) AS sizes
          FROM experiment_run_items
          WHERE TenantId = {tenantId:String}
            AND OccurredAt >= {minOccurredAt:DateTime64(3)}
            AND OccurredAt <= {maxOccurredAt:DateTime64(3)}
            AND ExperimentId = {experimentId:String}
            AND RunId IN ({runIds:Array(String)})
          GROUP BY RunId, RowIndex, TargetId, ResultType, Evaluator
        )
        GROUP BY RunId
      `,
        params: {
          tenantId: projectId,
          experimentId,
          runIds: runs.map((run) => run.runId),
          minOccurredAt: dateTimeParam(Math.min(...windows.map((window) => window.from))),
          maxOccurredAt: dateTimeParam(Math.max(...windows.map((window) => window.to))),
        },
      },
      rowOf: (row) => ({
        runId: row.runId,
        rows: Number(row.rows),
        targets: Number(row.targets),
        evaluators: Number(row.evaluators),
        items: Number(row.items),
        itemsBytes: Number(row.itemsBytes),
        biggestCellBytes: Number(row.biggestCellBytes),
      }),
    });
  }

  private async read<Row, Answer>({
    request,
    timeoutMs,
    rowOf,
  }: {
    request: QueryRequest;
    timeoutMs: number;
    rowOf: (row: Row) => Answer;
  }): Promise<ExperimentRunRead<Answer>> {
    try {
      const { rows } = await this.clickhouse.query<Row>({
        ...request,
        retryOnTimeout: false,
        settings: {
          ...READ_LIMITS,
          max_bytes_to_read: this.maxBytesToRead,
          max_execution_time: Math.max(1, Math.floor(timeoutMs / 1_000)),
        },
      });
      return { capped: false, rows: rows.map(rowOf) };
    } catch (error) {
      if (isReadLimit(error)) return { capped: true };
      throw error;
    }
  }
}

function isReadLimit(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const type = "type" in error ? String(error.type) : "";
  const code = "code" in error ? String(error.code) : "";
  return LIMIT_CODES.has(code) || LIMIT_ERROR.test(type) || LIMIT_ERROR.test(error.message);
}

const asTime = (value: NumberText | null): number | null => (value === null ? null : Number(value));

function dateTimeParam(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms)
    .toString({ fractionalSecondDigits: 3 })
    .replace("T", " ")
    .replace("Z", "");
}
