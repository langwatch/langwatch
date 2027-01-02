import { TupleParam } from "@clickhouse/client";
import type { ClickHouseQueryClient, IdBoundOptions } from "@langwatch/clickhouse-client";
import type {
  ExperimentRun,
  ExperimentRunAggregate,
  ExperimentRunListInput,
  ExperimentRunLookup,
  ExperimentRunPageInput,
  ExperimentRunListingSummary,
  ExperimentRunSummaryListInput,
  ExperimentRunWithItems,
  ExperimentRunWorkflowVersion,
} from "@langwatch/experiment-contract";
import {
  experimentRunSchema,
  serializedHandledErrorSchema,
  experimentRunTargetSchema,
  experimentRunWithItemsSchema,
} from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, toEpochMs } from "@langwatch/time";
import type { z } from "zod";

import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";
import { deriveRunCompleteness } from "../../rules/experiment-run-completeness.rules.ts";
import {
  COMPARISON_INPUT_FIELDS,
  type ExperimentRunCell,
} from "../../rules/experiment-run-erasure.rules.ts";
import { OCCURRED_AT_BUFFER_MS } from "../../rules/experiment-run-occurred-at.rules.ts";
import {
  runTargetFromStored,
  storedRunRepeatOf,
} from "../../rules/experiment-run-stored-target.rules.ts";
import { ExperimentRunRepository } from "../experiment-run.repository.ts";
import type { ExperimentWorkflowVersionRepository } from "../experiment-workflow-version.repository.ts";
import { ClickHouseExperimentRunStateRepository } from "./clickhouse.experiment-run-state.repository.ts";
import {
  buildDedupedRunItemsWhere,
  computeOccurredAtRangeForRuns,
  WARN_OLD_RUN_AGE_MS,
} from "./clickhouse.experiment-run.mapper.ts";

type QueryResult = { json<T>(): Promise<T[]> };
type ExperimentClickHouseClient = {
  query(input: {
    query: string;
    query_params: Record<string, unknown>;
    format: "JSONEachRow";
    idBound?: IdBoundOptions;
  }): Promise<QueryResult>;
};

type ClickHouseExperimentRunRepositoryOptions = {
  workflowVersions: ExperimentWorkflowVersionRepository;
  /** The routed client a GDPR erase deletes through (ADR-217); absent, an erase throws. */
  erasureClient?: ClickHouseQueryClient;
  resolveClient: (projectId: string) => Promise<ExperimentClickHouseClient | null>;
  tupleParam: (values: string[]) => unknown;
  telemetry: {
    trace<T>(
      input: {
        name: string;
        attributes: Record<string, string | number>;
      },
      operation: () => Promise<T>,
    ): Promise<T>;
    warnOldRuns(input: {
      projectId: string;
      oldestRunAgeDays: number;
      runCount: number;
      occurredAtBufferHours: number;
    }): void;
    error(
      input: {
        projectId: string;
        experimentId?: string;
        runId?: string;
        error: unknown;
      },
      message: string,
    ): void;
    warn(input: { projectId: string; error: unknown }, message: string): void;
  };
};

type RunRow = {
  TenantId: string;
  RunId: string;
  ExperimentId: string;
  WorkflowVersionId: string | null;
  Total: number;
  Progress: number;
  Targets: string;
  CreatedAt: string;
  UpdatedAt: string;
  FinishedAt: string | null;
  StoppedAt: string | null;
  ExpectedTargetResults?: number | string | null;
  ExpectedEvaluatorResults?: number | string | null;
  /** Absent until goose 00125 lands on the target; SELECT * reads it once it has. */
  Concurrency?: number | string | null;
};
type ItemRow = {
  TenantId: string;
  RunId: string;
  ExperimentId: string;
  RowIndex: number;
  TargetId: string;
  ResultType: "target" | "evaluator";
  DatasetEntry: string;
  Predicted: string | null;
  TargetCost: number | null;
  TargetDurationMs: number | null;
  TargetError: string | null;
  TargetDomainError: string | null;
  TraceId: string | null;
  EvaluatorId: string | null;
  EvaluatorName: string | null;
  EvaluationStatus: string;
  Score: number | null;
  Label: string | null;
  Passed: number | null;
  EvaluationDetails: string | null;
  EvaluationCost: number | null;
  EvaluationInputs: string | null;
  EvaluationDurationMs: number | null;
};
type StoredCellRow = Pick<
  ItemRow,
  "RowIndex" | "TargetId" | "TraceId" | "DatasetEntry" | "Predicted"
>;
/** Row numbers and trace ids a stored-cell read names at once; they travel in the query text. */
const CELLS_PER_LOOKUP = 500;
/** One page of stored cells; a lookup pages on until a short page, so none is cut silently. */
const STORED_CELLS_PAGE = 10_000;
/** How many of an experiment's newest runs a trace lookup searches. */
export const TRACE_LOOKUP_RUNS = 50;
const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let at = 0; at < values.length; at += size) chunks.push(values.slice(at, at + size));
  return chunks;
};
type BreakdownRow = {
  ExperimentId: string;
  RunId: string;
  EvaluatorId: string;
  EvaluatorName: string | null;
  avgScore: number | null;
  passRate: number | null;
  /** UInt64: ClickHouse sends it as a string. */
  hasPassedCount: number | string;
};
type CostRow = {
  ExperimentId: string;
  RunId: string;
  datasetCost: number | null;
  evaluationsCost: number | null;
  datasetAverageCost: number | null;
  datasetAverageDuration: number | null;
  evaluationsAverageCost: number | null;
  evaluationsAverageDuration: number | null;
};

const parseRecord = (value: string | null): Record<string, unknown> | undefined => {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};
const runKey = (experimentId: string, runId: string): string => `${experimentId}:${runId}`;

/**
 * One row per run. A store retried with the same state writes a second row with the same
 * UpdatedAt, so until ClickHouse merges them the latest-version read returns the run twice.
 */
function distinctRuns(rows: RunRow[]): RunRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = runKey(row.ExperimentId, row.RunId);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Runs per enrichment query. The `(experiment, run)` pairs travel as one URL query parameter,
 * and ClickHouse refuses a form field over 128 KiB ("Field value too long"). A list read can
 * hold 10,000 runs; 500 pairs of typical ids stay well under the limit.
 */
export const RUN_PAIRS_PER_ENRICHMENT_QUERY = 500;

/** Cells per verdict delete: their keys travel as one query parameter, under its 128 KiB. */
const CELLS_PER_ERASE = 500;

export class ClickHouseExperimentRunRepository extends ExperimentRunRepository {
  /** The `(experiment, run)` pair a keyset query binds as one ClickHouse tuple parameter. */
  static tupleParam(values: string[]): unknown {
    return new TupleParam(values);
  }

  /** Run-history telemetry through this module's logger; the request's own span is the trace. */
  static loggedTelemetry(): ClickHouseExperimentRunRepositoryOptions["telemetry"] {
    const logger = createLogger("langwatch:experiment");
    return {
      trace: (_input, operation) => operation(),
      warnOldRuns: (input) => logger.warn(input, "experiment run history reached far back in time"),
      error: (input, message) => logger.error(input, message),
      warn: (input, message) => logger.warn(input, message),
    };
  }

  static create(
    options: ClickHouseExperimentRunRepositoryOptions,
  ): ClickHouseExperimentRunRepository {
    return new ClickHouseExperimentRunRepository(options);
  }

  private constructor(private readonly options: ClickHouseExperimentRunRepositoryOptions) {
    super();
  }

  async findCellsOfTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ExperimentRunCell[]> {
    if (traceIds.length === 0) return [];
    const { rows } = await this.erasureClient().query<ExperimentRunCell>({
      tenantId,
      table: "experiment_run_items",
      kind: "read",
      sql: `
        SELECT DISTINCT ExperimentId AS experimentId, RunId AS runId, RowIndex AS index,
          TargetId AS targetId
        FROM experiment_run_items
        WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}
        ORDER BY experimentId, runId, index, targetId
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    return rows;
  }

  async eraseVerdicts({
    tenantId,
    cells,
  }: {
    tenantId: string;
    cells: readonly ExperimentRunCell[];
  }): Promise<void> {
    const clickhouse = this.erasureClient();
    for (let at = 0; at < cells.length; at += CELLS_PER_ERASE) {
      const chunk = cells.slice(at, at + CELLS_PER_ERASE);
      const rowKeys = chunk.map((cell) => [cell.experimentId, cell.runId, cell.index].join("\n"));
      const mutation = {
        tenantId,
        table: "experiment_run_items",
        change: "DELETE",
        where:
          "TenantId = {tenantId:String} " +
          "AND RunId IN {runIds:Array(String)} AND ResultType = 'evaluator' " +
          "AND (concat(ExperimentId, '\\n', RunId, '\\n', toString(RowIndex), '\\n', TargetId) " +
          "IN {cellKeys:Array(String)} " +
          "OR (concat(ExperimentId, '\\n', RunId, '\\n', toString(RowIndex)) " +
          "IN {rowKeys:Array(String)} AND arrayExists(field -> " +
          "JSONHas(ifNull(EvaluationInputs, ''), field), {comparisonFields:Array(String)})))",
        params: {
          tenantId,
          runIds: [...new Set(chunk.map((cell) => cell.runId))],
          rowKeys,
          cellKeys: chunk.map((cell, i) => `${rowKeys[i]}\n${cell.targetId}`),
          comparisonFields: [...COMPARISON_INPUT_FIELDS],
        },
      };
      await clickhouse.mutate({ mutations: [mutation] });
    }
  }

  async settleStateDeletes({
    tenantId,
    runKeys,
    erasureId,
  }: {
    tenantId: string;
    runKeys: readonly string[];
    erasureId: string;
  }): Promise<void> {
    if (runKeys.length === 0) return;
    await this.erasureClient().settleMutations({
      mutations: runKeys.map((aggregateId) =>
        ClickHouseExperimentRunStateRepository.deleteOf({ tenantId, aggregateId, erasureId }),
      ),
    });
  }

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    await this.erasureClient().mutate({
      mutations: [
        {
          tenantId,
          table: "experiment_run_items",
          change: "DELETE",
          where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
          params: { tenantId, traceIds: [...traceIds] },
        },
      ],
    });
  }

  private erasureClient(): ClickHouseQueryClient {
    const clickhouse = this.options.erasureClient;
    if (!clickhouse)
      throw new Error("The experiment run repository was built without its routed client");
    return clickhouse;
  }

  async findAll(input: ExperimentRunListInput): Promise<Record<string, ExperimentRun[]>> {
    return this.options.telemetry.trace(
      {
        name: "ExperimentRunService.listRuns",
        attributes: {
          "tenant.id": input.projectId,
          "experiment.count": input.experimentIds.length,
        },
      },
      async () => {
        if (input.experimentIds.length === 0) return {};
        try {
          const client = await this.requireClient(input.projectId);
          const runs = await this.enrichRuns(
            client,
            input.projectId,
            distinctRuns(await this.rowsForExperiments(client, input)),
          );
          const grouped: Record<string, ExperimentRun[]> = {};
          for (const run of runs) {
            (grouped[run.experimentId] ??= []).push(run);
          }
          return grouped;
        } catch (error) {
          this.options.telemetry.error(
            { projectId: input.projectId, error },
            "Failed to list experiment runs from ClickHouse",
          );
          throw new Error("Failed to list experiment runs from ClickHouse");
        }
      },
    );
  }

  async findAggregates(
    input: ExperimentRunListInput,
  ): Promise<Record<string, ExperimentRunAggregate>> {
    return this.options.telemetry.trace(
      {
        name: "ExperimentRunService.getRunAggregatesForExperimentIds",
        attributes: {
          "tenant.id": input.projectId,
          "experiment.count": input.experimentIds.length,
        },
      },
      async () => {
        if (input.experimentIds.length === 0) return {};

        const client = await this.requireClient(input.projectId);
        const result = await client.query({
          query: `
            SELECT
              ExperimentId,
              count() AS runsCount,
              max(toUnixTimestamp64Milli(CreatedAt)) AS lastRunAt
            FROM (
              SELECT
                ExperimentId,
                RunId,
                argMax(CreatedAt, UpdatedAt) AS CreatedAt
              FROM experiment_runs
              WHERE TenantId = {tenantId:String}
                AND ExperimentId IN ({experimentIds:Array(String)})
                {{idBound:experiment_runs.ExperimentId:experimentIds}}
              GROUP BY ExperimentId, RunId
            )
            GROUP BY ExperimentId
          `,
          query_params: {
            tenantId: input.projectId,
            experimentIds: input.experimentIds,
          },
          format: "JSONEachRow",
          idBound: { fallback: "unbounded" },
        });
        const rows = await result.json<{
          ExperimentId: string;
          runsCount: number | string;
          lastRunAt: number | string | null;
        }>();

        return Object.fromEntries(
          rows.map((row) => [
            row.ExperimentId,
            {
              runsCount: Number(row.runsCount),
              lastRunAt: row.lastRunAt === null ? null : Number(row.lastRunAt),
            },
          ]),
        );
      },
    );
  }

  async findSummaries(
    input: ExperimentRunSummaryListInput,
  ): Promise<Record<string, ExperimentRunListingSummary>> {
    return this.options.telemetry.trace(
      {
        name: "ExperimentRunService.listRunSummaries",
        attributes: {
          "tenant.id": input.projectId,
          "experiment.count": input.experimentIds?.length ?? 0,
        },
      },
      async () => {
        if (input.experimentIds?.length === 0) return {};
        const client = await this.requireClient(input.projectId);
        const scopedExperiments =
          input.experimentIds === undefined
            ? ""
            : "AND ExperimentId IN ({experimentIds:Array(String)})\n              {{idBound:experiment_runs.ExperimentId:experimentIds}}";
        const result = await client.query({
          query: `
            SELECT
              ExperimentId,
              count() AS runsCount,
              argMax(
                toUnixTimestamp64Milli(CreatedAt),
                tuple(CreatedAt, RunId)
              ) AS latestCreatedAt,
              argMax(
                toUnixTimestamp64Milli(LatestUpdatedAt),
                tuple(CreatedAt, RunId)
              ) AS latestUpdatedAt,
              argMax(
                if(FinishedAt IS NULL, toInt64(0), toUnixTimestamp64Milli(FinishedAt)),
                tuple(CreatedAt, RunId)
              ) AS latestFinishedAt,
              argMax(
                if(StoppedAt IS NULL, toInt64(0), toUnixTimestamp64Milli(StoppedAt)),
                tuple(CreatedAt, RunId)
              ) AS latestStoppedAt
            FROM (
              SELECT
                ExperimentId,
                RunId,
                argMax(CreatedAt, UpdatedAt) AS CreatedAt,
                max(UpdatedAt) AS LatestUpdatedAt,
                argMax(FinishedAt, UpdatedAt) AS FinishedAt,
                argMax(StoppedAt, UpdatedAt) AS StoppedAt
              FROM experiment_runs
              WHERE TenantId = {tenantId:String}
                ${scopedExperiments}
              GROUP BY ExperimentId, RunId
            )
            GROUP BY ExperimentId
          `,
          query_params: {
            tenantId: input.projectId,
            ...(input.experimentIds === undefined
              ? {}
              : { experimentIds: [...input.experimentIds] }),
          },
          format: "JSONEachRow",
          idBound: { fallback: "unbounded" },
        });
        const rows = await result.json<{
          ExperimentId: string;
          runsCount: number | string;
          latestCreatedAt: number | string;
          latestUpdatedAt: number | string;
          latestFinishedAt: number | string;
          latestStoppedAt: number | string;
        }>();
        return Object.fromEntries(
          rows.map((row) => {
            const finishedAt = Number(row.latestFinishedAt);
            const stoppedAt = Number(row.latestStoppedAt);
            return [
              row.ExperimentId,
              {
                runsCount: Number(row.runsCount),
                latestRun: {
                  timestamps: {
                    createdAt: Number(row.latestCreatedAt),
                    updatedAt: Number(row.latestUpdatedAt),
                    finishedAt: finishedAt > 0 ? finishedAt : null,
                    stoppedAt: stoppedAt > 0 ? stoppedAt : null,
                  },
                },
              },
            ];
          }),
        );
      },
    );
  }

  async listPage(
    input: ExperimentRunPageInput,
  ): Promise<{ runs: ExperimentRun[]; totalHits: number }> {
    return this.options.telemetry.trace(
      {
        name: "ExperimentRunService.listRunsForExperimentPaginated",
        attributes: {
          "tenant.id": input.projectId,
          "experiment.id": input.experimentId,
          page: input.page,
          pageSize: input.pageSize,
        },
      },
      async () => {
        const client = await this.requireClient(input.projectId);
        const offset = (input.page - 1) * input.pageSize;
        try {
          const [countResult, runsResult] = await Promise.all([
            client.query({
              query: `
              SELECT uniqExact(RunId) AS totalHits
              FROM experiment_runs
              WHERE TenantId = {tenantId:String}
                AND ExperimentId = {experimentId:String}
                {{idBound:experiment_runs.ExperimentId:experimentId}}
            `,
              query_params: {
                tenantId: input.projectId,
                experimentId: input.experimentId,
              },
              format: "JSONEachRow",
              idBound: { fallback: "unbounded" },
            }),
            // Paged by run, not by row: an unmerged duplicate row never takes a page slot.
            client.query({
              query: `
              SELECT *
              FROM experiment_runs AS t
              WHERE t.TenantId = {tenantId:String}
                AND t.ExperimentId = {experimentId:String}
                {{idBound:experiment_runs.ExperimentId:experimentId:t}}
                AND (t.TenantId, t.RunId, t.ExperimentId, t.UpdatedAt) IN (
                  SELECT TenantId, RunId, ExperimentId, latest
                  FROM (
                    SELECT
                      TenantId,
                      RunId,
                      ExperimentId,
                      max(UpdatedAt) AS latest,
                      argMax(CreatedAt, UpdatedAt) AS created
                    FROM experiment_runs
                    WHERE TenantId = {tenantId:String}
                      AND ExperimentId = {experimentId:String}
                      {{idBound:experiment_runs.ExperimentId:experimentId}}
                    GROUP BY TenantId, RunId, ExperimentId
                    ORDER BY created DESC, RunId DESC
                    LIMIT {pageSize:UInt32}
                    OFFSET {offset:UInt32}
                  )
                )
              ORDER BY t.CreatedAt DESC, t.RunId DESC
            `,
              query_params: {
                tenantId: input.projectId,
                experimentId: input.experimentId,
                pageSize: input.pageSize,
                offset,
              },
              format: "JSONEachRow",
              idBound: { fallback: "unbounded" },
            }),
          ]);
          const [countRows, runRows] = await Promise.all([
            countResult.json<{ totalHits: number | string }>(),
            runsResult.json<RunRow>(),
          ]);
          if (runRows.length === 0) {
            return { runs: [], totalHits: Number(countRows[0]?.totalHits ?? 0) };
          }
          return {
            totalHits: Number(countRows[0]?.totalHits ?? 0),
            runs: await this.enrichRuns(client, input.projectId, distinctRuns(runRows)),
          };
        } catch (error) {
          this.options.telemetry.error(
            { projectId: input.projectId, experimentId: input.experimentId, error },
            "Failed to list paginated experiment runs from ClickHouse",
          );
          throw new Error("Failed to list paginated experiment runs from ClickHouse");
        }
      },
    );
  }

  async findRun(input: ExperimentRunLookup): Promise<ExperimentRunWithItems | null> {
    return this.options.telemetry.trace(
      {
        name: "ExperimentRunService.getRun",
        attributes: { "tenant.id": input.projectId, "run.id": input.runId },
      },
      async () => {
        const client = await this.options.resolveClient(input.projectId);
        if (!client) return null;

        try {
          const result = await client.query({
            query: `
            SELECT *
            FROM experiment_runs
            WHERE TenantId = {tenantId:String}
              AND ExperimentId = {experimentId:String}
              AND RunId = {runId:String}
              {{idBound:experiment_runs.RunId:runId}}
              AND UpdatedAt = (
                SELECT max(UpdatedAt)
                FROM experiment_runs
                WHERE TenantId = {tenantId:String}
                  AND ExperimentId = {experimentId:String}
                  AND RunId = {runId:String}
                  {{idBound:experiment_runs.RunId:runId}}
              )
            LIMIT 1
          `,
            query_params: {
              tenantId: input.projectId,
              experimentId: input.experimentId,
              runId: input.runId,
            },
            format: "JSONEachRow",
            idBound: { fallback: "unbounded" },
          });
          const runRows = await result.json<RunRow>();
          const run = runRows[0];
          if (!run) return null;

          const range = computeOccurredAtRangeForRuns([run]);
          this.warnIfRunsAreOld(input.projectId, range.minMs, 1);
          const itemsResult = await client.query({
            query: `
            SELECT *
            FROM experiment_run_items
            WHERE TenantId = {tenantId:String}
              AND ExperimentId = {experimentId:String}
              AND RunId = {runId:String}
              AND OccurredAt >= {minOccurredAt:DateTime64(3)}
              AND OccurredAt <= {maxOccurredAt:DateTime64(3)}
              AND (TenantId, ExperimentId, RunId, RowIndex, TargetId, ResultType, coalesce(EvaluatorId, ''), OccurredAt) IN (
                SELECT
                  TenantId,
                  ExperimentId,
                  RunId,
                  RowIndex,
                  TargetId,
                  ResultType,
                  coalesce(EvaluatorId, ''),
                  max(OccurredAt)
                FROM experiment_run_items
                WHERE TenantId = {tenantId:String}
                  AND ExperimentId = {experimentId:String}
                  AND RunId = {runId:String}
                  AND OccurredAt >= {minOccurredAt:DateTime64(3)}
                  AND OccurredAt <= {maxOccurredAt:DateTime64(3)}
                GROUP BY TenantId, ExperimentId, RunId, RowIndex, TargetId, ResultType, coalesce(EvaluatorId, '')
              )
            ORDER BY RowIndex ASC, ResultType ASC
          `,
            query_params: {
              tenantId: input.projectId,
              experimentId: input.experimentId,
              runId: input.runId,
              minOccurredAt: range.minOccurredAt,
              maxOccurredAt: range.maxOccurredAt,
            },
            format: "JSONEachRow",
          });
          return mapRunWithItems(run, await itemsResult.json<ItemRow>(), input.projectId);
        } catch (error) {
          this.options.telemetry.error(
            { projectId: input.projectId, runId: input.runId, error },
            "Failed to fetch experiment run from ClickHouse",
          );
          throw new Error("Failed to fetch experiment run from ClickHouse");
        }
      },
    );
  }

  async findStoredCells(input: {
    tenantId: string;
    experimentId: string;
    runId: string;
    rowIndices: readonly number[];
    traceIds: readonly string[];
  }): Promise<StoredResultCell[]> {
    if (input.rowIndices.length === 0 && input.traceIds.length === 0) return [];
    const client = await this.options.resolveClient(input.tenantId);
    if (!client) return [];
    const runs = await client.query({
      query: `
        SELECT CreatedAt, UpdatedAt
        FROM experiment_runs
        WHERE TenantId = {tenantId:String}
          AND ExperimentId = {experimentId:String}
          AND RunId = {runId:String}
          {{idBound:experiment_runs.RunId:runId}}
        ORDER BY UpdatedAt DESC
        LIMIT 1
      `,
      query_params: {
        tenantId: input.tenantId,
        experimentId: input.experimentId,
        runId: input.runId,
      },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    const run = (await runs.json<{ CreatedAt: string; UpdatedAt: string }>())[0];
    if (!run) return [];
    const range = computeOccurredAtRangeForRuns([run]);
    const lookups = [
      ...chunksOf(input.rowIndices, CELLS_PER_LOOKUP).map((rows) => ({ rows, traces: [] })),
      ...chunksOf(input.traceIds, CELLS_PER_LOOKUP).map((traces) => ({ rows: [], traces })),
    ];
    const cells = new Map<string, StoredResultCell>();
    for (const lookup of lookups) {
      let isLastPage = false;
      for (let offset = 0; !isLastPage; offset += STORED_CELLS_PAGE) {
        const result = await client.query({
          query: `
          SELECT RowIndex, TargetId, TraceId, DatasetEntry, Predicted
          FROM experiment_run_items
          ${buildDedupedRunItemsWhere({
            extraFilters: [
              "ResultType = 'target'",
              "(RowIndex IN {rowIndices:Array(UInt32)} OR (TraceId IS NOT NULL AND TraceId IN {traceIds:Array(String)}))",
            ],
          })}
          ORDER BY RowIndex ASC, TargetId ASC
          LIMIT ${STORED_CELLS_PAGE} OFFSET ${offset}
        `,
          query_params: {
            tenantId: input.tenantId,
            runPairs: [this.options.tupleParam([input.experimentId, input.runId])],
            minOccurredAt: range.minOccurredAt,
            maxOccurredAt: range.maxOccurredAt,
            rowIndices: lookup.rows,
            traceIds: lookup.traces,
          },
          format: "JSONEachRow",
        });
        const page = await result.json<StoredCellRow>();
        for (const item of page) {
          const cell = storedCellOf(item);
          cells.set(`${cell.rowIndex}\n${cell.targetId}`, cell);
        }
        isLastPage = page.length < STORED_CELLS_PAGE;
      }
    }
    return [...cells.values()];
  }

  async findCellOfTrace(input: {
    tenantId: string;
    experimentId: string;
    traceId: string;
    targetId: string;
    rowIndex: number;
  }): Promise<{ runId: string; cell: StoredResultCell; distinctRows: number } | null> {
    const client = await this.options.resolveClient(input.tenantId);
    if (!client) return null;
    // Recency is the run's last event: UpdatedAt is the merge version, which a refold sets to now.
    const runsResult = await client.query({
      query: `
        SELECT
          RunId,
          min(CreatedAt) AS FirstCreatedAt,
          max(UpdatedAt) AS LastUpdatedAt,
          argMax(
            if(LastEventOccurredAt > toDateTime64(0, 3), LastEventOccurredAt, UpdatedAt),
            UpdatedAt
          ) AS LastActivityAt
        FROM experiment_runs
        WHERE TenantId = {tenantId:String}
          AND ExperimentId IN ({experimentIds:Array(String)})
          {{idBound:experiment_runs.ExperimentId:experimentIds}}
        GROUP BY RunId
        ORDER BY LastActivityAt DESC
        LIMIT ${TRACE_LOOKUP_RUNS}
      `,
      query_params: { tenantId: input.tenantId, experimentIds: [input.experimentId] },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    const runs = await runsResult.json<{
      RunId: string;
      FirstCreatedAt: string;
      LastUpdatedAt: string;
    }>();
    if (runs.length === 0) return null;
    const range = computeOccurredAtRangeForRuns(
      runs.map((run) => ({ CreatedAt: run.FirstCreatedAt, UpdatedAt: run.LastUpdatedAt })),
    );
    const result = await client.query({
      query: `
        SELECT RunId, RowIndex, TargetId, TraceId, DatasetEntry, Predicted
        FROM experiment_run_items
        ${buildDedupedRunItemsWhere({
          extraFilters: [
            "ResultType = 'target'",
            "TraceId = {traceId:String}",
            "TargetId = {targetId:String}",
          ],
        })}
        ORDER BY RowIndex = {rowIndex:UInt32} DESC, OccurredAt DESC
        LIMIT 200
      `,
      query_params: {
        tenantId: input.tenantId,
        runPairs: runs.map((run) => this.options.tupleParam([input.experimentId, run.RunId])),
        minOccurredAt: range.minOccurredAt,
        maxOccurredAt: range.maxOccurredAt,
        traceId: input.traceId,
        targetId: input.targetId,
        rowIndex: input.rowIndex,
      },
      format: "JSONEachRow",
    });
    const items = await result.json<StoredCellRow & { RunId: string }>();
    const item = items[0];
    if (!item) return null;
    return {
      runId: item.RunId,
      cell: storedCellOf(item),
      distinctRows: new Set(items.map((candidate) => Number(candidate.RowIndex))).size,
    };
  }

  private async requireClient(projectId: string): Promise<ExperimentClickHouseClient> {
    const client = await this.options.resolveClient(projectId);
    if (!client) throw new Error(`ClickHouse client unavailable for project ${projectId}`);
    return client;
  }

  private async rowsForExperiments(
    client: ExperimentClickHouseClient,
    input: ExperimentRunListInput,
  ): Promise<RunRow[]> {
    const result = await client.query({
      query: `
        SELECT *
        FROM experiment_runs AS t
        WHERE t.TenantId = {tenantId:String}
          AND t.ExperimentId IN ({experimentIds:Array(String)})
          {{idBound:experiment_runs.ExperimentId:experimentIds:t}}
          AND (t.TenantId, t.RunId, t.ExperimentId, t.UpdatedAt) IN (
            SELECT TenantId, RunId, ExperimentId, max(UpdatedAt)
            FROM experiment_runs
            WHERE TenantId = {tenantId:String}
              AND ExperimentId IN ({experimentIds:Array(String)})
              {{idBound:experiment_runs.ExperimentId:experimentIds}}
            GROUP BY TenantId, RunId, ExperimentId
          )
        ORDER BY t.CreatedAt DESC
        LIMIT 10000
      `,
      query_params: {
        tenantId: input.projectId,
        experimentIds: input.experimentIds,
      },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    return result.json<RunRow>();
  }

  private async enrichRuns(
    client: ExperimentClickHouseClient,
    projectId: string,
    rows: RunRow[],
  ): Promise<ExperimentRun[]> {
    if (rows.length === 0) return [];
    const range = computeOccurredAtRangeForRuns(rows);
    this.warnIfRunsAreOld(projectId, range.minMs, rows.length);
    const [versions, { breakdowns, costs }] = await Promise.all([
      this.findWorkflowVersions(
        projectId,
        rows.flatMap((row) => (row.WorkflowVersionId ? [row.WorkflowVersionId] : [])),
      ),
      this.enrichmentRowsInChunks({ client, projectId, rows }),
    ]);
    const byKey = <T extends { ExperimentId: string; RunId: string }>(values: T[]) =>
      new Map(values.map((value) => [runKey(value.ExperimentId, value.RunId), value]));
    const costsByKey = byKey(costs);
    const breakdownsByKey = new Map<string, BreakdownRow[]>();
    for (const value of breakdowns) {
      const key = runKey(value.ExperimentId, value.RunId);
      const existing = breakdownsByKey.get(key) ?? [];
      existing.push(value);
      breakdownsByKey.set(key, existing);
    }
    return rows.map((row) =>
      mapRun({
        row,
        workflowVersion: versions[row.WorkflowVersionId ?? ""] ?? null,
        breakdown: breakdownsByKey.get(runKey(row.ExperimentId, row.RunId)),
        costs: costsByKey.get(runKey(row.ExperimentId, row.RunId)),
      }),
    );
  }

  /**
   * The per-evaluator breakdown and cost rows, read `RUN_PAIRS_PER_ENRICHMENT_QUERY` runs at a
   * time so no parameter exceeds ClickHouse's limit. Chunks run one after the other, so a
   * large list read holds two queries open, not forty.
   */
  private async enrichmentRowsInChunks({
    client,
    projectId,
    rows,
  }: {
    client: ExperimentClickHouseClient;
    projectId: string;
    rows: RunRow[];
  }): Promise<{ breakdowns: BreakdownRow[]; costs: CostRow[] }> {
    const breakdowns: BreakdownRow[] = [];
    const costs: CostRow[] = [];
    for (let start = 0; start < rows.length; start += RUN_PAIRS_PER_ENRICHMENT_QUERY) {
      const chunk = rows.slice(start, start + RUN_PAIRS_PER_ENRICHMENT_QUERY);
      const range = computeOccurredAtRangeForRuns(chunk);
      const runPairs = chunk.map((row) => this.options.tupleParam([row.ExperimentId, row.RunId]));
      const [breakdownResult, costResult] = await Promise.all([
        client.query({
          query: `
            SELECT
              ExperimentId,
              RunId,
              EvaluatorId,
              max(EvaluatorName) AS EvaluatorName,
              avg(Score) AS avgScore,
              if(countIf(Passed IS NOT NULL) > 0, countIf(Passed = 1) / countIf(Passed IS NOT NULL), NULL) AS passRate,
              countIf(Passed IS NOT NULL) AS hasPassedCount
            FROM experiment_run_items
            ${buildDedupedRunItemsWhere({
              extraFilters: ["ResultType = 'evaluator'", "EvaluationStatus = 'processed'"],
            })}
            GROUP BY ExperimentId, RunId, EvaluatorId
            LIMIT 10000
          `,
          query_params: {
            tenantId: projectId,
            runPairs,
            minOccurredAt: range.minOccurredAt,
            maxOccurredAt: range.maxOccurredAt,
          },
          format: "JSONEachRow",
        }),
        // `CarriedOver = 0` everywhere here: a run holds a snapshot of the whole
        // board, and the cells it copied in were paid for by the run that
        // produced them. What the run reports it spent, and how long it took, is
        // its own work only. The per-evaluator breakdown above deliberately keeps
        // carried rows, because a pass rate describes the board the run stands for.
        client.query({
          query: `
            SELECT
              ExperimentId,
              RunId,
              sumIf(TargetCost, ResultType = 'target' AND CarriedOver = 0) AS datasetCost,
              sumIf(EvaluationCost, ResultType = 'evaluator' AND CarriedOver = 0) AS evaluationsCost,
              avgIf(TargetCost, ResultType = 'target' AND CarriedOver = 0 AND TargetCost IS NOT NULL) AS datasetAverageCost,
              avgIf(TargetDurationMs, ResultType = 'target' AND CarriedOver = 0 AND TargetDurationMs IS NOT NULL) AS datasetAverageDuration,
              avgIf(EvaluationCost, ResultType = 'evaluator' AND CarriedOver = 0 AND EvaluationCost IS NOT NULL) AS evaluationsAverageCost,
              avgIf(EvaluationDurationMs, ResultType = 'evaluator' AND CarriedOver = 0 AND EvaluationDurationMs IS NOT NULL) AS evaluationsAverageDuration
            FROM experiment_run_items
            ${buildDedupedRunItemsWhere()}
            GROUP BY ExperimentId, RunId
            LIMIT 10000
          `,
          query_params: {
            tenantId: projectId,
            runPairs,
            minOccurredAt: range.minOccurredAt,
            maxOccurredAt: range.maxOccurredAt,
          },
          format: "JSONEachRow",
        }),
      ]);
      const [chunkBreakdowns, chunkCosts] = await Promise.all([
        breakdownResult.json<BreakdownRow>(),
        costResult.json<CostRow>(),
      ]);
      breakdowns.push(...chunkBreakdowns);
      costs.push(...chunkCosts);
    }
    return { breakdowns, costs };
  }

  async findWorkflowVersions(
    projectId: string,
    versionIds: string[],
  ): Promise<Record<string, ExperimentRunWorkflowVersion>> {
    return this.options.workflowVersions.findByIds({ projectId, versionIds });
  }

  private warnIfRunsAreOld(projectId: string, minMs: number, runCount: number): void {
    const ageMs = nowInstant().epochMilliseconds - minMs;
    if (ageMs <= WARN_OLD_RUN_AGE_MS) return;
    this.options.telemetry.warnOldRuns({
      projectId,
      oldestRunAgeDays: Math.floor(ageMs / (24 * 60 * 60 * 1000)),
      runCount,
      occurredAtBufferHours: OCCURRED_AT_BUFFER_MS / (60 * 60 * 1000),
    });
  }
}
function instantOf(value: string): number {
  return toEpochMs(`${value.replace(" ", "T")}Z`);
}

function timestamps(row: RunRow): {
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  stoppedAt: number | null;
} {
  return {
    createdAt: instantOf(row.CreatedAt),
    updatedAt: instantOf(row.UpdatedAt),
    finishedAt: row.FinishedAt ? instantOf(row.FinishedAt) : null,
    stoppedAt: row.StoppedAt ? instantOf(row.StoppedAt) : null,
  };
}

function mapRun({
  row,
  workflowVersion,
  breakdown,
  costs,
}: {
  row: RunRow;
  workflowVersion: ExperimentRunWorkflowVersion | null;
  breakdown: BreakdownRow[] | undefined;
  costs: CostRow | undefined;
}): ExperimentRun {
  const evaluations: ExperimentRun["summary"]["evaluations"] = {};
  for (const item of breakdown ?? []) {
    const decided = Number(item.hasPassedCount);
    evaluations[item.EvaluatorId] = {
      name: item.EvaluatorName ?? item.EvaluatorId,
      averageScore: item.avgScore,
      ...(decided > 0 && item.passRate !== null
        ? { averagePassed: item.passRate, decidedItems: decided }
        : {}),
    };
  }
  return experimentRunSchema.parse({
    experimentId: row.ExperimentId,
    runId: row.RunId,
    workflowVersion,
    timestamps: timestamps(row),
    progress: row.Progress,
    total: row.Total,
    ...recordedConcurrencyOf(row),
    ...recordedRepeatOf(row.Targets),
    targets: parseTargets(row.Targets),
    summary: {
      datasetCost: costs?.datasetCost ?? undefined,
      evaluationsCost: costs?.evaluationsCost ?? undefined,
      datasetAverageCost: costs?.datasetAverageCost ?? undefined,
      datasetAverageDuration: costs?.datasetAverageDuration ?? undefined,
      evaluationsAverageCost: costs?.evaluationsAverageCost ?? undefined,
      evaluationsAverageDuration: costs?.evaluationsAverageDuration ?? undefined,
      evaluations,
    },
  });
}

function mapRunWithItems(run: RunRow, items: ItemRow[], projectId: string): ExperimentRunWithItems {
  const targets = parseTargets(run.Targets);
  const dataset = items.filter((item) => item.ResultType === "target").map(datasetEntryOf);
  const evaluations = items.filter((item) => item.ResultType !== "target").map(evaluationOf);
  const runTimestamps = timestamps(run);
  return experimentRunWithItemsSchema.parse({
    experimentId: run.ExperimentId,
    runId: run.RunId,
    projectId,
    workflowVersionId: run.WorkflowVersionId,
    progress: run.Progress,
    total: run.Total,
    ...recordedConcurrencyOf(run),
    ...recordedRepeatOf(run.Targets),
    targets,
    dataset,
    evaluations,
    timestamps: runTimestamps,
    completeness: deriveRunCompleteness({
      ended: runTimestamps.finishedAt !== null || runTimestamps.stoppedAt !== null,
      received: { dataset: dataset.length, evaluations: evaluations.length },
      expected: expectedCountsOf(run),
    }),
  });
}

/** The cells the run kept in flight, null when none was recorded; ClickHouse may send a string. */
function recordedConcurrencyOf(run: RunRow): { concurrency: number | null } {
  const { Concurrency: concurrency } = run;
  return {
    concurrency: concurrency === null || concurrency === undefined ? null : Number(concurrency),
  };
}

/** How many times the run repeated every dataset row, read from its stored targets. */
function recordedRepeatOf(targetsJson: string): { repeat: number | null } {
  let repeat = 1;
  try {
    repeat = storedRunRepeatOf(JSON.parse(targetsJson));
  } catch {
    // unreadable targets record no repeat
  }
  return { repeat: repeat > 1 ? repeat : null };
}

/** The counts the run reported, unknown where it reported none; ClickHouse may answer a string. */
function expectedCountsOf(run: RunRow): { dataset: number | null; evaluations: number | null } {
  const { ExpectedTargetResults: rows, ExpectedEvaluatorResults: verdicts } = run;
  return {
    dataset: rows === null || rows === undefined ? null : Number(rows),
    evaluations: verdicts === null || verdicts === undefined ? null : Number(verdicts),
  };
}

function datasetEntryOf(item: ItemRow): ExperimentRunWithItems["dataset"][number] {
  const domainError = serializedHandledErrorSchema.safeParse(parseRecord(item.TargetDomainError));
  const predicted = parseRecord(item.Predicted);
  return {
    index: item.RowIndex,
    targetId: item.TargetId && item.TargetId !== "default" ? item.TargetId : null,
    entry: parseRecord(item.DatasetEntry) ?? {},
    ...(predicted ? { predicted } : {}),
    cost: item.TargetCost,
    duration: item.TargetDurationMs,
    error: item.TargetError,
    ...(domainError.success ? { domainError: domainError.data } : {}),
    traceId: item.TraceId,
  };
}

function storedCellOf(item: StoredCellRow): StoredResultCell {
  return {
    rowIndex: item.RowIndex,
    targetId: item.TargetId,
    traceId: item.TraceId ? item.TraceId : null,
    entry: parseRecord(item.DatasetEntry) ?? {},
    predicted: parseRecord(item.Predicted) ?? null,
  };
}

function evaluationOf(item: ItemRow): ExperimentRunWithItems["evaluations"][number] {
  return {
    evaluator: item.EvaluatorId ?? "",
    name: item.EvaluatorName,
    targetId: item.TargetId && item.TargetId !== "default" ? item.TargetId : null,
    status:
      item.EvaluationStatus === "processed" || item.EvaluationStatus === "skipped"
        ? item.EvaluationStatus
        : "error",
    index: item.RowIndex,
    score: item.Score,
    label: item.Label,
    passed: item.Passed === null ? null : item.Passed === 1,
    details: item.EvaluationDetails,
    cost: item.EvaluationCost,
    inputs: parseRecord(item.EvaluationInputs) ?? null,
    duration: item.EvaluationDurationMs ?? null,
  };
}

function parseTargets(value: string): z.infer<typeof experimentRunTargetSchema>[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    const targets = experimentRunTargetSchema
      .array()
      .safeParse(Array.isArray(parsed) ? parsed.map(runTargetFromStored) : parsed);
    return targets.success && targets.data.length > 0 ? targets.data : null;
  } catch {
    return null;
  }
}
