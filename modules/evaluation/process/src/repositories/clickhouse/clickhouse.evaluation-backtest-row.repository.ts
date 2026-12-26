import { type ClickHouseQueryClient, withoutRemovedTraces } from "@langwatch/clickhouse-client";
import { nowInstant, toDate } from "@langwatch/time";
import { z } from "zod";

import type {
  BacktestAnswerCount,
  EvaluationBacktestRunRow,
} from "../../rules/evaluation-backtest-run.rules.ts";
import type { EvaluationBacktestRowRepository } from "../evaluation-backtest-run.repository.ts";
import type { EvaluationClickHouseResolver } from "./clickhouse.evaluation-session.store.ts";

const TABLE_NAME = "evaluation_backtest_rows" as const;

const previousSchema = z.object({
  status: z.enum(["processed", "skipped", "error"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
});
const flag = z.coerce
  .number()
  .nullable()
  .transform((value) => (value === null ? null : value === 1));
const storedRowsSchema = z.array(
  z.object({
    Position: z.coerce.number(),
    RowId: z.string(),
    TraceId: z.string(),
    ConversationId: z.string(),
    Status: z.enum(["claimed", "processed", "skipped", "error"]),
    Passed: flag,
    Score: z.number().nullable(),
    Label: z.string().nullable(),
    Details: z.string().nullable(),
    Excerpt: z.string().nullable(),
    Expected: z.string().nullable(),
    Previous: z.string(),
    Agrees: flag,
    CostUsd: z.number().nullable(),
  }),
);

const answerCountsSchema = z.array(
  z.object({
    Status: z.enum(["processed", "skipped", "error"]),
    Passed: flag,
    Label: z.string().nullable(),
    Answers: z.coerce.number(),
    LowestScore: z.number().nullable(),
    HighestScore: z.number().nullable(),
  }),
);

/** The answers a run's tally names; a free text category could have one a row. */
const MOST_ANSWERS = 10;
/** The rows a member may list: a dataset row has no trace, so it is never left out here. */
const LISTED = `Status != 'claimed' AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}`;

const ROW_COLUMNS = `Position, RowId, TraceId, ConversationId, Status, Passed, Score, Label, Details,
  Excerpt, Expected, Previous, Agrees, CostUsd`;

type BacktestRowClients = Readonly<{
  resolveClient: EvaluationClickHouseResolver;
  /** The erasure is a statement without rows, which a session does not send. */
  resolveQueryClient: (tenantId: string) => Promise<Pick<ClickHouseQueryClient, "command">>;
}>;

/**
 * The `evaluation_backtest_rows` table. A run holds 1,000 rows at most under one key prefix, so
 * `FINAL` collapses a claimed row and its verdict over a few granules.
 */
export class ClickHouseEvaluationBacktestRowRepository implements EvaluationBacktestRowRepository {
  static create(options: BacktestRowClients): ClickHouseEvaluationBacktestRowRepository {
    return new ClickHouseEvaluationBacktestRowRepository(options);
  }

  private constructor(private readonly clients: BacktestRowClients) {}

  async upsertRows({
    projectId,
    backtestId,
    rows,
    retentionDaysOf,
  }: {
    projectId: string;
    backtestId: string;
    rows: readonly EvaluationBacktestRunRow[];
    retentionDaysOf: (row: EvaluationBacktestRunRow) => number;
  }): Promise<void> {
    if (rows.length === 0) return;
    const client = await this.clients.resolveClient(projectId);
    const writtenAt = toDate(nowInstant());
    await client.insert({
      table: TABLE_NAME,
      values: rows.map((row) => ({
        TenantId: projectId,
        BacktestId: backtestId,
        ...recordOf(row),
        CreatedAt: writtenAt,
        WrittenAt: writtenAt,
        _retention_days: retentionDaysOf(row),
      })),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
    });
  }

  findBetween({
    projectId,
    backtestId,
    start,
    end,
  }: {
    projectId: string;
    backtestId: string;
    start: number;
    end: number;
  }): Promise<EvaluationBacktestRunRow[]> {
    return this.read({
      projectId,
      backtestId,
      where: "AND Position >= {start:UInt32} AND Position < {end:UInt32}",
      params: { start, end },
    });
  }

  findJudged({
    projectId,
    backtestId,
    onlyDisagreeing,
    offset,
    limit,
  }: {
    projectId: string;
    backtestId: string;
    onlyDisagreeing: boolean;
    offset: number;
    limit: number;
  }): Promise<EvaluationBacktestRunRow[]> {
    return this.read({
      projectId,
      backtestId,
      where: `AND ${LISTED} ${onlyDisagreeing ? "AND Agrees = 0" : ""}`,
      page: "LIMIT {limit:UInt32} OFFSET {offset:UInt32}",
      params: { limit, offset },
    });
  }

  async countAnswers({
    projectId,
    backtestId,
  }: {
    projectId: string;
    backtestId: string;
  }): Promise<BacktestAnswerCount[]> {
    const client = await this.clients.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT Status, Passed, Label, count() AS Answers,
          min(Score) AS LowestScore, max(Score) AS HighestScore
        FROM ${TABLE_NAME} FINAL
        WHERE TenantId = {tenantId:String} AND BacktestId = {backtestId:String}
          AND ${LISTED}
        GROUP BY Status, Passed, Label
        ORDER BY Answers DESC, Status ASC, Passed DESC, Label ASC
        LIMIT {limit:UInt32}`,
      query_params: { tenantId: projectId, backtestId, limit: MOST_ANSWERS },
      format: "JSONEachRow",
    });
    return answerCountsSchema.parse(await result.json()).map((row) => ({
      status: row.Status,
      passed: row.Passed,
      label: row.Label,
      count: row.Answers,
      lowestScore: row.LowestScore,
      highestScore: row.HighestScore,
    }));
  }

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    const client = await this.clients.resolveQueryClient(tenantId);
    await client.command({
      tenantId,
      table: TABLE_NAME,
      sql: `ALTER TABLE ${TABLE_NAME} DELETE WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
      params: { tenantId, traceIds: [...traceIds] },
      settings: { mutations_sync: 2 },
    });
  }

  private async read({
    projectId,
    backtestId,
    where,
    page = "",
    params,
  }: {
    projectId: string;
    backtestId: string;
    where: string;
    page?: string;
    params: Record<string, unknown>;
  }): Promise<EvaluationBacktestRunRow[]> {
    const client = await this.clients.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT ${ROW_COLUMNS}
        FROM ${TABLE_NAME} FINAL
        WHERE TenantId = {tenantId:String} AND BacktestId = {backtestId:String}
          ${where}
        ORDER BY Position ASC
        ${page}`,
      query_params: { ...params, tenantId: projectId, backtestId },
      format: "JSONEachRow",
    });
    return storedRowsSchema.parse(await result.json()).map((row) => ({
      position: row.Position,
      rowId: row.RowId,
      traceId: row.TraceId === "" ? null : row.TraceId,
      conversationId: row.ConversationId === "" ? null : row.ConversationId,
      status: row.Status,
      passed: row.Passed,
      score: row.Score,
      label: row.Label,
      details: row.Details,
      excerpt: row.Excerpt,
      expected: row.Expected,
      previous: row.Previous === "" ? null : previousSchema.parse(JSON.parse(row.Previous)),
      agrees: row.Agrees,
      costUsd: row.CostUsd,
    }));
  }
}

function recordOf(row: EvaluationBacktestRunRow): Record<string, unknown> {
  return {
    Position: row.position,
    RowId: row.rowId,
    TraceId: row.traceId ?? "",
    ConversationId: row.conversationId ?? "",
    Status: row.status,
    Passed: row.passed === null ? null : Number(row.passed),
    Score: row.score,
    Label: row.label,
    Details: row.details,
    Excerpt: row.excerpt,
    Expected: row.expected,
    Previous: row.previous === null ? "" : JSON.stringify(row.previous),
    Agrees: row.agrees === null ? null : Number(row.agrees),
    CostUsd: row.costUsd,
  };
}
