import { COUNT_SETTINGS, withoutRemovedTraces } from "@langwatch/clickhouse-client";
import { INSTANT_EVAL_RESULTS_CEILING } from "@langwatch/instant-eval-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import type {
  EvalResultRecord,
  EvalResultsMatchKey,
  EvalResultsRecallQuery,
  EvalResultsRepository,
  EvalResultsTraceQuery,
  EvalTraceResult,
  RecalledEvalResult,
} from "../eval-results.repository.ts";
import {
  EVAL_RESULTS_BY_QUESTION_TABLE,
  EVAL_RESULTS_FILLED_MARKER,
} from "./clickhouse.eval-results-fill.repository.ts";
import {
  evalResultsInsertBatches,
  evalResultsRecallParameters,
  evalResultsTraceParameters,
  evalTraceResultRowSchema,
  recalledEvalResultRowSchema,
  toEvalResultValues,
  toEvalTraceResult,
  toRecalledEvalResult,
} from "./clickhouse.eval-results.mapper.ts";
import type {
  InstantEvalClickHouseMember,
  InstantEvalClickHouseResolver,
} from "./clickhouse.instant-eval-session.store.ts";

const TABLE_NAME = "eval_results" as const;
/** The same rows sorted by question: a view copies each insert, the fill step the older rows. */
const BY_QUESTION_TABLE_NAME = EVAL_RESULTS_BY_QUESTION_TABLE;

const totalRowsSchema = z.array(z.object({ Total: z.string() }));
const traceRowsSchema = z.array(evalTraceResultRowSchema);
const recalledRowsSchema = z.array(recalledEvalResultRowSchema);

const logger = createLogger("langwatch:instant-evals:eval-results-repository");

/**
 * The latest judged row per key, read as one tuple: an aggregate over a Nullable column skips
 * its NULLs, so a separate argMax per column could mix two rows into one verdict. On the copy
 * sorted by question, one question over many traces reads only that question's granules.
 */
const recallQuery = (table: string): string => `
  SELECT
    TraceId,
    SpanId,
    QuestionHash,
    InputHash,
    Latest.1 AS LatestSourceId,
    Latest.2 AS Score,
    Latest.3 AS Label,
    Latest.4 AS Probability,
    Latest.5 AS Probabilities,
    toUnixTimestamp64Milli(Latest.6) AS LatestJudgedAt,
    toUnixTimestamp64Milli(Latest.7) AS LatestUpdatedAt,
    Latest.8 AS InputOriginalTokens,
    Latest.9 AS InputFittedTokens
  FROM (
    SELECT
      TraceId,
      SpanId,
      QuestionHash,
      InputHash,
      argMax(
        (SourceId, Score, Label, Probability, Probabilities, JudgedAt, UpdatedAt, InputOriginalTokens, InputFittedTokens),
        (JudgedAt, UpdatedAt, SourceId)
      ) AS Latest
    FROM ${table}
    WHERE TenantId = {tenantId:String}
      AND OccurredAt >= {occurredFrom:DateTime64(3)}
      AND OccurredAt <= {occurredUntil:DateTime64(3)}
      AND TraceId IN ({traceIds:Array(String)})
      AND SpanId IN ({spanIds:Array(String)})
      AND QuestionHash IN ({questionHashes:Array(String)})
      AND JudgeModel = {judgeModel:String}
      AND InputHash IN ({inputHashes:Array(String)})
      AND KeyVersion = {keyVersion:UInt16}
      AND Status = {status:String}
    GROUP BY TraceId, SpanId, QuestionHash, InputHash
  )`;

/**
 * The drawer's read: per span, question and judged column, the row a judged one wins over any
 * failed or skipped one, then the latest, read as one tuple as recall is. A prefix read of the
 * sort key; a monitor's rows are left out, as the trace shows them from evaluation_runs.
 */
const TRACE_QUERY = `
  SELECT
    SpanId,
    QuestionHash,
    JudgedColumn,
    Latest.1 AS LatestQuestion,
    Latest.2 AS LatestKind,
    Latest.3 AS LatestStatus,
    Latest.4 AS LatestProbability,
    Latest.5 AS LatestScore,
    Latest.6 AS LatestLabel,
    Latest.7 AS LatestJudgeModel,
    Latest.8 AS LatestSource,
    Latest.9 AS LatestSourceId,
    toUnixTimestamp64Milli(Latest.10) AS LatestJudgedAt,
    toUnixTimestamp64Milli(Latest.11) AS LatestUpdatedAt
  FROM (
    SELECT
      SpanId,
      QuestionHash,
      JudgedColumn,
      argMax(
        (Question, Kind, Status, Probability, Score, Label, JudgeModel, Source, SourceId, JudgedAt, UpdatedAt),
        (Status = {judged:String}, JudgedAt, UpdatedAt, SourceId)
      ) AS Latest
    FROM ${TABLE_NAME}
    WHERE TenantId = {tenantId:String}
      AND OccurredAt >= {occurredFrom:DateTime64(3)}
      AND OccurredAt <= {occurredUntil:DateTime64(3)}
      AND TraceId = {traceId:String}
      AND KeyVersion = {keyVersion:UInt16}
      AND Source != {monitor:String}
      AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
    GROUP BY SpanId, QuestionHash, JudgedColumn
  )
  ORDER BY LatestJudgedAt DESC, SpanId, QuestionHash, JudgedColumn
  LIMIT ${INSTANT_EVAL_RESULTS_CEILING}`;

type EvalResultsMember = Pick<InstantEvalClickHouseMember, "mutate"> &
  Partial<Pick<InstantEvalClickHouseMember, "query">>;

const keyOf = (key: EvalResultsMatchKey): string =>
  JSON.stringify([key.traceId, key.spanId, key.questionHash, key.inputHash]);

export class ClickHouseEvalResultsRepository implements EvalResultsRepository {
  /** Tenants whose server's copy holds the older rows too; a filled copy stays filled. */
  readonly #filledTenants = new Set<string>();

  private constructor(
    private readonly resolveClient: InstantEvalClickHouseResolver,
    private readonly clickhouse: EvalResultsMember | undefined,
  ) {}

  static create({
    resolveClient,
    clickhouse,
  }: {
    resolveClient: InstantEvalClickHouseResolver;
    /** The routing member: the erasure's delete, and the read of the copy's filled mark. */
    clickhouse?: EvalResultsMember;
  }): ClickHouseEvalResultsRepository {
    return new ClickHouseEvalResultsRepository(resolveClient, clickhouse);
  }

  /** Deletes every result of these traces, waiting for every replica (ADR-217). */
  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    if (!this.clickhouse) {
      throw new Error("The Instant Evals results repository was built without its writer");
    }
    await this.clickhouse.mutate({
      mutations: [TABLE_NAME, BY_QUESTION_TABLE_NAME].map((table) => ({
        tenantId,
        table,
        change: "DELETE",
        where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
        params: { tenantId, traceIds: [...traceIds] },
      })),
    });
  }

  async insert(records: readonly EvalResultRecord[]): Promise<void> {
    const [first] = records;
    if (!first) return;

    // One tenant per call, checked rather than trusted: this value chooses which ClickHouse
    // the batch is written to, so a mixed batch would land one project's results in another's.
    const tenantId = first.TenantId;
    const foreign = records.find((record) => record.TenantId !== tenantId);
    if (foreign) {
      throw new Error(
        `eval_results batch mixes tenants (${tenantId} and ${foreign.TenantId}); refusing to write`,
      );
    }

    const client = await this.resolveClient(tenantId);
    for (const batch of evalResultsInsertBatches(records)) {
      await client.insert({
        table: TABLE_NAME,
        values: batch.map(toEvalResultValues),
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    }
    logger.debug(
      { tenantId, source: first.Source, sourceId: first.SourceId, count: records.length },
      "Instant Evals results written",
    );
  }

  /**
   * Reads the copy sorted by question. Until the fill step has marked the tenant's server filled,
   * the keys the copy misses are read from eval_results too, so a text judged before the copy
   * existed is never judged, and billed, again.
   */
  async findLatestJudged(query: EvalResultsRecallQuery): Promise<readonly RecalledEvalResult[]> {
    if (query.keys.length === 0) return [];
    const copied = await this.#recall({ table: BY_QUESTION_TABLE_NAME, query });
    const found = new Set(copied.map(keyOf));
    const missed = query.keys.filter((key) => !found.has(keyOf(key)));
    if (missed.length === 0 || (await this.#isCopyFilled(query.tenantId))) return copied;
    const older = await this.#recall({ table: TABLE_NAME, query: { ...query, keys: missed } });
    return [...copied, ...older.filter((result) => !found.has(keyOf(result)))];
  }

  async #recall({
    table,
    query,
  }: {
    table: string;
    query: EvalResultsRecallQuery;
  }): Promise<RecalledEvalResult[]> {
    const client = await this.resolveClient(query.tenantId);
    const result = await client.query({
      query: recallQuery(table),
      query_params: evalResultsRecallParameters(query),
      format: "JSONEachRow",
    });
    return recalledRowsSchema.parse(await result.json()).map(toRecalledEvalResult);
  }

  /** Whether the fill step marked the tenant's server filled; without the member, never. */
  async #isCopyFilled(tenantId: string): Promise<boolean> {
    if (this.#filledTenants.has(tenantId)) return true;
    if (!this.clickhouse?.query) return false;
    const { rows } = await this.clickhouse.query<{ filled: number }>({
      tenantId,
      sql:
        `SELECT 1 AS filled FROM ${BY_QUESTION_TABLE_NAME} ` +
        "WHERE TenantId = '' AND QuestionHash = {filledMark:String} LIMIT 1",
      params: { filledMark: EVAL_RESULTS_FILLED_MARKER },
      // The mark belongs to no tenant; the tenant only routes the read to its own server.
      SKIP_TENANT_CHECK: true,
    });
    if (rows.length > 0) this.#filledTenants.add(tenantId);
    return rows.length > 0;
  }

  async findLatestByTrace(query: EvalResultsTraceQuery): Promise<readonly EvalTraceResult[]> {
    const client = await this.resolveClient(query.tenantId);
    const result = await client.query({
      query: TRACE_QUERY,
      query_params: evalResultsTraceParameters(query),
      format: "JSONEachRow",
    });

    return traceRowsSchema.parse(await result.json()).map(toEvalTraceResult);
  }

  /** Per project, so each read routes to the tenant's server; FINAL, as the report always read. */
  async countJudged({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<number> {
    const window =
      since === undefined ? "" : "AND JudgedAt >= fromUnixTimestamp64Milli({since:Int64})";
    const perProject = await Promise.all(
      [...new Set(projectIds)].map(async (tenantId) => {
        const client = await this.resolveClient(tenantId);
        const result = await client.query({
          query: `
            SELECT toString(count()) AS Total
            FROM ${TABLE_NAME} FINAL
            WHERE TenantId = {tenantId:String}
              AND Status = {status:String}
              ${window}`,
          query_params:
            since === undefined
              ? { tenantId, status: "judged" }
              : { tenantId, status: "judged", since },
          format: "JSONEachRow",
          clickhouse_settings: COUNT_SETTINGS,
          retryOnTimeout: false,
        });
        const [row] = totalRowsSchema.parse(await result.json());
        return Number.parseInt(row?.Total ?? "0", 10);
      }),
    );
    return perProject.reduce((sum, total) => sum + total, 0);
  }
}
