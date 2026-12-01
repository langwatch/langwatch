import { TupleParam } from "@clickhouse/client";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { Temporal } from "@langwatch/time";

import { runOccurredAtWindow } from "../../rules/experiment-run-occurred-at.rules.ts";
import { PLATFORM_METADATA_PREFIX } from "../../rules/experiment-run-stored-target.rules.ts";
import {
  ExperimentRunSizeRepository,
  type ExperimentRunResultSize,
  type ExperimentRunShape,
  type ExperimentRunTotals,
} from "../experiment-run-size.repository.ts";

/** The read scans whole cells to measure them: spill the grouping early and stop at 2 GB. */
const RESULT_SIZE_SETTINGS = {
  max_bytes_before_external_group_by: 500_000_000,
  max_memory_usage: 2_000_000_000,
};

type TotalsRow = {
  experimentId: string;
  runs: number | string;
  unfinishedRuns: number | string;
  lastRunAt: number | string;
  lastUnfinishedUpdateAt: number | string;
};
type ShapeRow = {
  experimentId: string;
  runId: string;
  createdAt: number | string;
  updatedAt: number | string;
  targets: number | string;
  metadataKeys: number | string;
};
type ResultSizeRow = {
  experimentId: string;
  runId: string;
  rows: number | string;
  targets: number | string;
  evaluators: number | string;
  biggestCellBytes: number | string;
};

/** Run sizes computed in ClickHouse: lengths and counts leave it, never a stored value. */
export class ClickHouseExperimentRunSizeRepository extends ExperimentRunSizeRepository {
  static create(clickhouse: ClickHouseQueryClient): ClickHouseExperimentRunSizeRepository {
    return new ClickHouseExperimentRunSizeRepository(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  async findTotals({
    projectId,
    experimentIds,
  }: {
    projectId: string;
    experimentIds: readonly string[];
  }): Promise<ExperimentRunTotals[]> {
    if (experimentIds.length === 0) return [];
    const { rows } = await this.clickhouse.query<TotalsRow>({
      tenantId: projectId,
      sql: `
        SELECT
          ExperimentId AS experimentId,
          count() AS runs,
          countIf(latest.2 = 0) AS unfinishedRuns,
          max(latest.1) AS lastRunAt,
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
      params: { tenantId: projectId, experimentIds: [...experimentIds] },
      idBound: { fallback: "unbounded" },
    });
    return rows.map((row) => ({
      experimentId: row.experimentId,
      runs: Number(row.runs),
      unfinishedRuns: Number(row.unfinishedRuns),
      lastRunAt: Number(row.lastRunAt),
      ...(Number(row.unfinishedRuns) > 0
        ? { lastUnfinishedUpdateAt: Number(row.lastUnfinishedUpdateAt) }
        : {}),
    }));
  }

  async findNewestRuns({
    projectId,
    experimentIds,
    perExperiment,
  }: {
    projectId: string;
    experimentIds: readonly string[];
    perExperiment: number;
  }): Promise<ExperimentRunShape[]> {
    if (experimentIds.length === 0) return [];
    const { rows } = await this.clickhouse.query<ShapeRow>({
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
              ifNull(JSONArrayLength(Targets), 0),
              length(arrayDistinct(arrayFilter(
                key -> NOT startsWith(key, {platformPrefix:String}),
                arrayFlatten(arrayMap(
                  target -> JSONExtractKeys(target, 'metadata'),
                  JSONExtractArrayRaw(Targets)
                ))
              )))
            ),
            UpdatedAt
          ) AS latest,
          latest.2 AS targets,
          latest.3 AS metadataKeys
        FROM experiment_runs
        WHERE TenantId = {tenantId:String}
          AND ExperimentId IN ({experimentIds:Array(String)})
          {{idBound:experiment_runs.ExperimentId:experimentIds}}
        GROUP BY ExperimentId, RunId
        ORDER BY createdAt DESC, runId ASC
        LIMIT {perExperiment:UInt32} BY experimentId
      `,
      params: {
        tenantId: projectId,
        experimentIds: [...experimentIds],
        perExperiment,
        platformPrefix: PLATFORM_METADATA_PREFIX,
      },
      idBound: { fallback: "unbounded" },
    });
    return rows.map((row) => ({
      experimentId: row.experimentId,
      runId: row.runId,
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      targets: Number(row.targets),
      metadataKeys: Number(row.metadataKeys),
    }));
  }

  async findResultSizes({
    projectId,
    runs,
  }: {
    projectId: string;
    runs: readonly ExperimentRunShape[];
  }): Promise<ExperimentRunResultSize[]> {
    if (runs.length === 0) return [];
    const window = runOccurredAtWindow({
      createdAt: Math.min(...runs.map((run) => run.createdAt)),
      updatedAt: Math.max(...runs.map((run) => run.updatedAt)),
    });
    const { rows } = await this.clickhouse.query<ResultSizeRow>({
      tenantId: projectId,
      sql: `
        SELECT
          ExperimentId AS experimentId,
          RunId AS runId,
          uniqExact(RowIndex) AS rows,
          uniqExactIf(TargetId, ResultType = 'target') AS targets,
          uniqExactIf(Evaluator, ResultType = 'evaluator') AS evaluators,
          max(cellBytes) AS biggestCellBytes
        FROM (
          SELECT
            ExperimentId,
            RunId,
            RowIndex,
            TargetId,
            ResultType,
            coalesce(EvaluatorId, '') AS Evaluator,
            argMax(
              greatest(
                length(DatasetEntry),
                ifNull(length(Predicted), 0),
                ifNull(length(TargetError), 0),
                ifNull(length(TargetDomainError), 0),
                ifNull(length(Label), 0),
                ifNull(length(EvaluationDetails), 0),
                ifNull(length(EvaluationInputs), 0)
              ),
              OccurredAt
            ) AS cellBytes
          FROM experiment_run_items
          WHERE TenantId = {tenantId:String}
            AND OccurredAt >= {minOccurredAt:DateTime64(3)}
            AND OccurredAt <= {maxOccurredAt:DateTime64(3)}
            AND (ExperimentId, RunId) IN {runPairs:Array(Tuple(String, String))}
          GROUP BY ExperimentId, RunId, RowIndex, TargetId, ResultType, Evaluator
        )
        GROUP BY ExperimentId, RunId
      `,
      params: {
        tenantId: projectId,
        runPairs: runs.map((run) => new TupleParam([run.experimentId, run.runId])),
        minOccurredAt: dateTimeParam(window.from),
        maxOccurredAt: dateTimeParam(window.to),
      },
      settings: RESULT_SIZE_SETTINGS,
    });
    return rows.map((row) => ({
      experimentId: row.experimentId,
      runId: row.runId,
      rows: Number(row.rows),
      targets: Number(row.targets),
      evaluators: Number(row.evaluators),
      biggestCellBytes: Number(row.biggestCellBytes),
    }));
  }
}

function dateTimeParam(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms)
    .toString({ fractionalSecondDigits: 3 })
    .replace("T", " ")
    .replace("Z", "");
}
