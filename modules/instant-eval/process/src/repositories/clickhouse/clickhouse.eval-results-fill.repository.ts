import {
  type ClickHouseQueryClient,
  idIndexFillTargets,
  isBatchTooLarge,
  type QueryRequest,
  TRACE_REMOVALS_TABLE,
} from "@langwatch/clickhouse-client";

import type {
  EvalResultsFillCopy,
  EvalResultsFillRepository,
  EvalResultsFillTarget,
} from "../eval-results-fill.repository.ts";

const SOURCE_TABLE = "eval_results" as const;
export const EVAL_RESULTS_BY_QUESTION_TABLE = "eval_results_by_question" as const;
/** 00148's view: never altered, so its metadata time is when the copy started filling. */
const EVAL_RESULTS_BY_QUESTION_VIEW = "eval_results_by_question_mv";

/** The QuestionHash of the tenantless row written once a target's older rows are in the copy. */
export const EVAL_RESULTS_FILLED_MARKER = "__fill_complete__";

/** Every column of 00148's copy, in the view's order. */
const COPIED_COLUMNS =
  "TenantId, TraceId, SpanId, QuestionHash, Question, Kind, JudgeModel, InputHash, " +
  "JudgedColumn, KeyVersion, Source, SourceId, Status, Score, Label, Probability, " +
  "Probabilities, Error, OccurredAt, JudgedAt, UpdatedAt, _retention_days";

/** One partition is read whole and streamed; no aggregation holds it in memory. */
const COPY_SETTINGS = { max_threads: 4, max_execution_time: 600 } as const;

/** One mutation names at most this many traces, so its statement stays small. */
const ERASE_BATCH_TRACE_IDS = 1000;

/** Copies the eval_results rows older than 00148's view into the copy sorted by question. */
export class ClickHouseEvalResultsFillRepository implements EvalResultsFillRepository {
  static create({
    clickhouse,
  }: {
    clickhouse: ClickHouseQueryClient;
  }): ClickHouseEvalResultsFillRepository {
    return new ClickHouseEvalResultsFillRepository(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {}

  targets(): readonly EvalResultsFillTarget[] {
    return idIndexFillTargets({ privateRoutes: this.clickhouse.privateRoutes() });
  }

  async partitions({ target }: { target: EvalResultsFillTarget }): Promise<string[]> {
    const { rows } = await this.clickhouse.query<{ partition_id: string }>({
      ...routeOf(target),
      sql:
        "SELECT DISTINCT partition_id FROM system.parts " +
        "WHERE database = currentDatabase() AND table = {source:String} AND active " +
        "ORDER BY partition_id DESC",
      params: { source: SOURCE_TABLE },
      table: "system.parts",
      kind: "read",
      // The part list describes the server, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return rows.map((row) => row.partition_id);
  }

  async copy({
    target,
    partition,
    slice,
    slices,
  }: {
    target: EvalResultsFillTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<EvalResultsFillCopy> {
    const sliced = slices > 1 ? " AND cityHash64(TraceId) % {slices:UInt32} = {slice:UInt32}" : "";
    try {
      await this.clickhouse.command({
        ...routeOf(target),
        sql:
          `INSERT INTO ${EVAL_RESULTS_BY_QUESTION_TABLE} (${COPIED_COLUMNS}) ` +
          `SELECT ${COPIED_COLUMNS} FROM ${SOURCE_TABLE} ` +
          "WHERE _partition_id = {partition:String}" +
          sliced,
        params: { partition, slice, slices },
        table: EVAL_RESULTS_BY_QUESTION_TABLE,
        kind: "write",
        settings: COPY_SETTINGS,
        // A fill copies every tenant's rows of one partition; each row keeps its own tenant.
        SKIP_TENANT_CHECK: true,
        // The fill walks every partition by design, cold ones included, once each.
        SKIP_COLD_SCAN_CHECK: true,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error, isTooLarge: isBatchTooLarge(error) };
    }
  }

  async isFilled({ target }: { target: EvalResultsFillTarget }): Promise<boolean> {
    const { rows } = await this.clickhouse.query<{ filled: number }>({
      ...routeOf(target),
      sql:
        `SELECT 1 AS filled FROM ${EVAL_RESULTS_BY_QUESTION_TABLE} ` +
        "WHERE TenantId = '' AND QuestionHash = {filledMark:String} LIMIT 1",
      params: { filledMark: EVAL_RESULTS_FILLED_MARKER },
      table: EVAL_RESULTS_BY_QUESTION_TABLE,
      kind: "read",
      // The mark belongs to no tenant: its TenantId is '', which no real tenant has.
      SKIP_TENANT_CHECK: true,
    });
    return rows.length > 0;
  }

  async eraseDeletedTraces({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    const { rows } = await this.clickhouse.query<{ TenantId: string; TraceId: string }>({
      ...routeOf(target),
      // Only erasures since 00148's view existed can have left rows in the copy: earlier ones
      // emptied eval_results before the fill read it. The set held in memory is those alone.
      sql:
        `SELECT DISTINCT TenantId, TraceId FROM ${EVAL_RESULTS_BY_QUESTION_TABLE} ` +
        "WHERE TenantId != '' AND (TenantId, TraceId) IN (" +
        `SELECT TenantId, TraceId FROM ${TRACE_REMOVALS_TABLE} WHERE State = 'deleted' ` +
        "AND UpdatedAt >= (SELECT metadata_modification_time - INTERVAL 1 DAY FROM system.tables " +
        "WHERE database = currentDatabase() AND name = {view:String}))",
      params: { view: EVAL_RESULTS_BY_QUESTION_VIEW },
      table: EVAL_RESULTS_BY_QUESTION_TABLE,
      kind: "read",
      // Every tenant's deletions the copy holds; each pair is erased under its own tenant below.
      SKIP_TENANT_CHECK: true,
    });
    for (const [tenantId, traceIds] of traceIdsByTenant(rows)) {
      for (let start = 0; start < traceIds.length; start += ERASE_BATCH_TRACE_IDS) {
        await this.clickhouse.command({
          ...routeOf(target),
          sql:
            `ALTER TABLE ${EVAL_RESULTS_BY_QUESTION_TABLE} DELETE ` +
            "WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
          params: { tenantId, traceIds: traceIds.slice(start, start + ERASE_BATCH_TRACE_IDS) },
          table: EVAL_RESULTS_BY_QUESTION_TABLE,
          kind: "write",
          settings: { mutations_sync: 2 },
          // Routed to the target read above, which the tenant's own route may not be.
          SKIP_TENANT_CHECK: true,
        });
      }
    }
  }

  async markFilled({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    await this.clickhouse.command({
      ...routeOf(target),
      // No retention keeps the mark forever, as the table's TTL reads it.
      sql:
        `INSERT INTO ${EVAL_RESULTS_BY_QUESTION_TABLE} ` +
        "(TenantId, TraceId, QuestionHash, _retention_days) VALUES ('', '', {filledMark:String}, 0)",
      params: { filledMark: EVAL_RESULTS_FILLED_MARKER },
      table: EVAL_RESULTS_BY_QUESTION_TABLE,
      kind: "write",
      // The mark belongs to no tenant: its TenantId is '', which no real tenant has.
      SKIP_TENANT_CHECK: true,
    });
  }
}

/** Each tenant's distinct trace ids: a trace deleted twice has two 'deleted' rows. */
function traceIdsByTenant(
  rows: readonly { TenantId: string; TraceId: string }[],
): Map<string, string[]> {
  const byTenant = new Map<string, Set<string>>();
  for (const row of rows) {
    const traceIds = byTenant.get(row.TenantId) ?? new Set<string>();
    traceIds.add(row.TraceId);
    byTenant.set(row.TenantId, traceIds);
  }
  return new Map([...byTenant].map(([tenantId, traceIds]) => [tenantId, [...traceIds]]));
}

/** Routes a statement to the target: the shared server, or a private route's organisation. */
function routeOf(target: EvalResultsFillTarget): Pick<QueryRequest, "tenantId" | "organizationId"> {
  return target.organizationId === undefined
    ? { tenantId: "" }
    : { tenantId: "", organizationId: target.organizationId };
}
