import type { ClickHouseClientResolver } from "@langwatch/clickhouse-client";
import { OFFLOADED_INPUTS_MARKER_KEY } from "@langwatch/evaluation-contract";
import { EVENT_LOG_ERASURE_MAX_AGGREGATES, EventLogErasure } from "@langwatch/eventing/server";

import type { OffloadedInputObject, TraceRunsErasure } from "../evaluation.repository.ts";

/** The evaluation aggregate's type in the event log; its id is the evaluation id. */
const EVALUATION_AGGREGATE_TYPE = "evaluation";
/** evaluation_runs and its by-trace id index, the evaluation-owned tables that carry TraceId. */
const TABLES = ["evaluation_runs", "evaluation_runs_by_trace_id_index"] as const;

/**
 * Erases evaluation's rows of traces deleted forever (ADR-217): the runs' events first (they hold
 * the evaluated inputs), then the runs and their by-trace index. The ids are read before any
 * delete, so a retry after a partial run still finds every evaluation to erase.
 */
export class EvaluationRunClickHouseErasureRepository {
  static create(options: {
    resolveQueryClient: ClickHouseClientResolver;
  }): EvaluationRunClickHouseErasureRepository {
    return new EvaluationRunClickHouseErasureRepository(options);
  }

  private constructor(private readonly options: { resolveQueryClient: ClickHouseClientResolver }) {}

  async findInputObjectsOnlyOfTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<OffloadedInputObject[]> {
    if (traceIds.length === 0) return [];
    const clickhouse = await this.options.resolveQueryClient(tenantId);
    const marker = `JSONExtractString(ifNull(Inputs, ''), '${OFFLOADED_INPUTS_MARKER_KEY}'`;
    const holdsMarker = `position(ifNull(Inputs, ''), '${OFFLOADED_INPUTS_MARKER_KEY}') > 0`;
    const found = await clickhouse.query<{ key: string; sha256: string }>({
      tenantId,
      table: "evaluation_runs",
      // ID_BOUND_SKIP: an erasure must see every row, indexed or not.
      sql: `
        SELECT DISTINCT ${marker}, 'key') AS key, ${marker}, 'sha256') AS sha256
        FROM evaluation_runs
        WHERE TenantId = {tenantId:String}
          AND TraceId IN {traceIds:Array(String)}
          AND ${holdsMarker}
          AND (
            ${marker}, 'sha256') = ''
            OR ${marker}, 'sha256') NOT IN (
              SELECT ${marker}, 'sha256')
              FROM evaluation_runs
              WHERE TenantId = {tenantId:String}
                AND ifNull(TraceId, '') NOT IN {traceIds:Array(String)}
                AND ${holdsMarker}
            )
          )
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    return found.rows;
  }

  async eraseTraces({
    tenantId,
    traceIds,
    evaluationIds: storedIds,
  }: TraceRunsErasure): Promise<void> {
    if (traceIds.length === 0) return;
    const isJustStored = storedIds !== undefined;
    const clickhouse = await this.options.resolveQueryClient(tenantId);
    const params = { tenantId, traceIds: [...traceIds] };
    const found = await clickhouse.query<{ evaluationId: string }>({
      tenantId,
      table: "evaluation_runs",
      // ID_BOUND_SKIP: an erasure must see every row, indexed or not.
      sql: `
        SELECT DISTINCT EvaluationId AS evaluationId
        FROM evaluation_runs
        WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}
      `,
      params,
    });
    // In one order, so a retry mostly asks for the same chunks and finds their deletes. Rows gone
    // since can shift a chunk: its delete is sent again and finds no events left.
    const evaluationIds = [
      ...new Set([...(storedIds ?? []), ...found.rows.map((row) => row.evaluationId)]),
    ].toSorted();
    const eventLog = EventLogErasure.create({ client: clickhouse });
    for (let at = 0; at < evaluationIds.length; at += EVENT_LOG_ERASURE_MAX_AGGREGATES) {
      await eventLog.eraseAggregates({
        tenantId,
        aggregateType: EVALUATION_AGGREGATE_TYPE,
        aggregateIds: evaluationIds.slice(at, at + EVENT_LOG_ERASURE_MAX_AGGREGATES),
        isJustStored,
      });
    }
    const mutations = TABLES.map((table) => ({
      tenantId,
      table,
      change: "DELETE",
      where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
      params,
    }));
    await (isJustStored
      ? clickhouse.sendMutations({ mutations })
      : clickhouse.mutate({ mutations }));
  }
}
