import { nowInstant, Temporal, toDate } from "@langwatch/time";
import { z } from "zod";

import {
  evaluationBacktestDefinitionSchema,
  evaluationBacktestSpentBudgetSchema,
} from "../../rules/evaluation-backtest-definition.rules.ts";
import type {
  EvaluationBacktestRunRepository,
  StoredBacktestRun,
} from "../evaluation-backtest-run.repository.ts";
import type { EvaluationClickHouseResolver } from "./clickhouse.evaluation-session.store.ts";

const TABLE_NAME = "evaluation_backtests" as const;

const epochMs = z.coerce.number();
const runRowsSchema = z.array(
  z.object({
    BacktestId: z.string(),
    MonitorId: z.string(),
    UserId: z.string(),
    Definition: z.string(),
    Status: z.enum(["running", "stopping", "finished", "stopped", "failed"]),
    SpentBudget: z.string(),
    ErrorCode: z.string(),
    Total: z.coerce.number(),
    LastPage: z.coerce.number(),
    Judged: z.coerce.number(),
    Errors: z.coerce.number(),
    Matched: z.coerce.number(),
    Compared: z.coerce.number(),
    CostUsd: z.coerce.number(),
    HasLateCosts: z.coerce.number(),
    CreatedAtMs: epochMs,
    UpdatedAtMs: epochMs,
    FinishedAtMs: epochMs.nullable(),
    AcceptedAtMs: epochMs,
    OccurredAtMs: epochMs,
    LastEventId: z.string(),
    ProjectionVersion: z.string(),
  }),
);
type RunRow = z.infer<typeof runRowsSchema>[number];

const RUN_COLUMNS = `
  BacktestId, MonitorId, UserId, Definition, Status, SpentBudget, ErrorCode, Total, LastPage,
  Judged, Errors, Matched, Compared, CostUsd, HasLateCosts, LastEventId, ProjectionVersion,
  toUnixTimestamp64Milli(CreatedAt) AS CreatedAtMs,
  toUnixTimestamp64Milli(UpdatedAt) AS UpdatedAtMs,
  toUnixTimestamp64Milli(FinishedAt) AS FinishedAtMs,
  toUnixTimestamp64Milli(AcceptedAt) AS AcceptedAtMs,
  toUnixTimestamp64Milli(OccurredAt) AS OccurredAtMs`;

const dateOf = (epochMilliseconds: number) =>
  toDate(Temporal.Instant.fromEpochMilliseconds(epochMilliseconds));

/** The `evaluation_backtests` table: every write is a whole row, the latest one is the run. */
export class ClickHouseEvaluationBacktestRunRepository implements EvaluationBacktestRunRepository {
  static create(options: {
    resolveClient: EvaluationClickHouseResolver;
  }): ClickHouseEvaluationBacktestRunRepository {
    return new ClickHouseEvaluationBacktestRunRepository(options.resolveClient);
  }

  private constructor(private readonly resolveClient: EvaluationClickHouseResolver) {}

  async upsert({
    projectId,
    run,
    retentionDays,
  }: {
    projectId: string;
    run: StoredBacktestRun;
    retentionDays: number;
  }): Promise<void> {
    const client = await this.resolveClient(projectId);
    await client.insert({
      table: TABLE_NAME,
      values: [
        {
          TenantId: projectId,
          ...recordOf(run),
          WrittenAt: toDate(nowInstant()),
          _retention_days: retentionDays,
        },
      ],
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
    });
  }

  async findById({
    projectId,
    backtestId,
  }: {
    projectId: string;
    backtestId: string;
  }): Promise<StoredBacktestRun[]> {
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT ${RUN_COLUMNS}
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String} AND BacktestId = {backtestId:String}
        ORDER BY WrittenAt DESC
        LIMIT 1`,
      query_params: { tenantId: projectId, backtestId },
      format: "JSONEachRow",
    });
    return runRowsSchema.parse(await result.json()).map(runOf);
  }

  /** The filtered columns never change between a run's versions, so none can match a stale one. */
  async findLatest({
    projectId,
    monitorId,
    userId,
    sinceMs,
    untilMs,
  }: {
    projectId: string;
    monitorId: string | null;
    userId: string;
    sinceMs: number;
    untilMs: number;
  }): Promise<StoredBacktestRun[]> {
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT ${RUN_COLUMNS}
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND MonitorId = {monitorId:String}
          AND (MonitorId != '' OR UserId = {userId:String})
          AND CreatedAt >= fromUnixTimestamp64Milli({sinceMs:Int64})
          AND CreatedAt <= fromUnixTimestamp64Milli({untilMs:Int64})
        ORDER BY CreatedAt DESC, BacktestId DESC, WrittenAt DESC
        LIMIT 1`,
      query_params: { tenantId: projectId, monitorId: monitorId ?? "", userId, sinceMs, untilMs },
      format: "JSONEachRow",
    });
    return runRowsSchema.parse(await result.json()).map(runOf);
  }
}

function recordOf({
  state,
  cursor,
  occurredAt,
  updatedAt,
  version,
}: StoredBacktestRun): Record<string, unknown> {
  return {
    BacktestId: state.backtestId,
    MonitorId: state.monitorId ?? "",
    UserId: state.userId,
    Definition: state.definition === null ? "" : JSON.stringify(state.definition),
    Status: state.status,
    SpentBudget: state.spentBudget === null ? "" : JSON.stringify(state.spentBudget),
    ErrorCode: state.errorCode ?? "",
    Total: state.total,
    LastPage: state.lastPage,
    Judged: state.judged,
    Errors: state.errors,
    Matched: state.matched,
    Compared: state.compared,
    CostUsd: state.costUsd,
    HasLateCosts: state.hasLateCosts ? 1 : 0,
    CreatedAt: dateOf(state.startedAt),
    UpdatedAt: dateOf(updatedAt),
    FinishedAt: state.finishedAt === null ? null : dateOf(state.finishedAt),
    AcceptedAt: dateOf(cursor.acceptedAt),
    OccurredAt: dateOf(occurredAt),
    LastEventId: cursor.eventId,
    ProjectionVersion: version,
  };
}

function runOf(row: RunRow): StoredBacktestRun {
  return {
    state: {
      backtestId: row.BacktestId,
      definition:
        row.Definition === ""
          ? null
          : evaluationBacktestDefinitionSchema.parse(JSON.parse(row.Definition)),
      monitorId: row.MonitorId === "" ? null : row.MonitorId,
      userId: row.UserId,
      status: row.Status,
      spentBudget:
        row.SpentBudget === ""
          ? null
          : evaluationBacktestSpentBudgetSchema.parse(JSON.parse(row.SpentBudget)),
      errorCode: row.ErrorCode === "" ? null : row.ErrorCode,
      total: row.Total,
      lastPage: row.LastPage,
      judged: row.Judged,
      errors: row.Errors,
      matched: row.Matched,
      compared: row.Compared,
      costUsd: row.CostUsd,
      hasLateCosts: row.HasLateCosts === 1,
      startedAt: row.CreatedAtMs,
      finishedAt: row.FinishedAtMs,
    },
    cursor: { acceptedAt: row.AcceptedAtMs, eventId: row.LastEventId },
    occurredAt: row.OccurredAtMs,
    createdAt: row.CreatedAtMs,
    updatedAt: row.UpdatedAtMs,
    version: row.ProjectionVersion,
  };
}
