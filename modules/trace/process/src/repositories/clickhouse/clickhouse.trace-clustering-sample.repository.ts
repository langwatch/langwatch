import { withoutRemovedTraces } from "@langwatch/clickhouse-client";
import { z } from "zod";

import {
  type TraceClusteringLabelWeekRow,
  TraceClusteringSampleRepository,
  type TraceTopicAssignmentRow,
} from "../../features/topic/repositories/trace-clustering-sample.repository.ts";
import type { TraceClickHouseResolver } from "./clickhouse.trace-member-client.repository.ts";

const assignedRowsSchema = z.array(
  z.object({
    TraceId: z.string(),
    TopicId: z.string().nullable(),
    SubTopicId: z.string().nullable(),
    ConversationId: z.string().nullable(),
    OccurredAtMs: z.string(),
  }),
);

const presenceRowsSchema = z.array(z.object({ found: z.string() }));

const labelWeekRowsSchema = z.array(
  z.object({
    week: z.string(),
    resolved: z.string(),
    dangling: z.string(),
    empty: z.string(),
    unlabelled: z.string(),
  }),
);

/** Topic's reads of trace_summaries: labels by week, labelled traces and conversation presence. */
export class ClickHouseTraceClusteringSampleRepository extends TraceClusteringSampleRepository {
  static create(options: {
    resolveClient: TraceClickHouseResolver;
  }): ClickHouseTraceClusteringSampleRepository {
    return new ClickHouseTraceClusteringSampleRepository(options.resolveClient);
  }

  private constructor(private readonly resolveClient: TraceClickHouseResolver) {
    super();
  }

  async countLabelsByWeek(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
    topicIds: readonly string[];
    subtopicIds: readonly string[];
  }): Promise<TraceClusteringLabelWeekRow[]> {
    const client = await this.resolveClient(input.tenantId);
    // argMax collapse over a tuple: a whole-range aggregate spills, and a NULL label stays NULL.
    const result = await client.query({
      query: `
        SELECT
          toString(week) AS week,
          toString(countIf(NOT isDangling AND NOT isMarked AND isLabelled)) AS resolved,
          toString(countIf(isDangling)) AS dangling,
          toString(countIf(NOT isDangling AND isMarked)) AS empty,
          toString(countIf(NOT isLabelled)) AS unlabelled
        FROM (
          SELECT
            toStartOfWeek(tupleElement(__latest, 1), 1, 'UTC') AS week,
            tupleElement(__latest, 2) AS topicId,
            tupleElement(__latest, 3) AS subtopicId,
            topicId IS NOT NULL OR subtopicId IS NOT NULL AS isLabelled,
            ifNull(topicId, '-') = '' OR ifNull(subtopicId, '-') = '' AS isMarked,
            (ifNull(topicId, '') != '' AND topicId NOT IN {topicIds:Array(String)})
              OR (ifNull(subtopicId, '') != '' AND subtopicId NOT IN {subtopicIds:Array(String)})
              AS isDangling
          FROM (
            SELECT argMax(__latest_row, __version) AS __latest
            FROM (
              SELECT
                TenantId,
                TraceId,
                UpdatedAt AS __version,
                tuple(OccurredAt, TopicId, SubTopicId) AS __latest_row
              FROM trace_summaries
              WHERE TenantId = {tenantId:String}
                AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
                AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
                AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
            )
            GROUP BY TenantId, TraceId
          )
        )
        GROUP BY week
        ORDER BY week
      `,
      query_params: {
        tenantId: input.tenantId,
        windowStartMs: input.windowStartMs,
        windowEndMs: input.windowEndMs,
        topicIds: input.topicIds.length > 0 ? [...input.topicIds] : ["__none__"],
        subtopicIds: input.subtopicIds.length > 0 ? [...input.subtopicIds] : ["__none__"],
      },
      format: "JSONEachRow",
    });

    return labelWeekRowsSchema.parse(await result.json()).map((row) => ({
      weekStartMs: Date.parse(`${row.week}T00:00:00Z`),
      resolved: parseInt(row.resolved, 10),
      dangling: parseInt(row.dangling, 10),
      empty: parseInt(row.empty, 10),
      unlabelled: parseInt(row.unlabelled, 10),
    }));
  }

  async findAssignedRows(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
    searchAfter?: readonly [number, string];
    limit: number;
  }): Promise<TraceTopicAssignmentRow[]> {
    // Over a tuple, so a label cleared to NULL in the latest version is read as cleared, as below
    const having = [`ifNull(tupleElement(argMax(tuple(TopicId), UpdatedAt), 1), '') != ''`];
    if (input.searchAfter) {
      having.push(`(
        toUnixTimestamp64Milli(argMax(OccurredAt, UpdatedAt)) < {lastTs:UInt64}
        OR (
          toUnixTimestamp64Milli(argMax(OccurredAt, UpdatedAt)) = {lastTs:UInt64}
          AND TraceId > {lastTraceId:String}
        )
      )`);
    }
    const client = await this.resolveClient(input.tenantId);
    // Keys first, then each paged trace's latest labels; the map column is read for the page only.
    const result = await client.query({
      query: `
        WITH page AS (
          SELECT TraceId
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
            AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
          GROUP BY TenantId, TraceId
          HAVING ${having.join(" AND ")}
          ORDER BY argMax(OccurredAt, UpdatedAt) DESC, TraceId ASC
          LIMIT {pageLimit:UInt32}
        )
        SELECT
          TraceId,
          tupleElement(__latest, 1) AS TopicId,
          tupleElement(__latest, 2) AS SubTopicId,
          nullIf(tupleElement(__latest, 3), '') AS ConversationId,
          toString(tupleElement(__latest, 4)) AS OccurredAtMs
        FROM (
          SELECT
            TraceId,
            argMax(
              tuple(
                TopicId,
                SubTopicId,
                Attributes['gen_ai.conversation.id'],
                toUnixTimestamp64Milli(OccurredAt)
              ),
              UpdatedAt
            ) AS __latest
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
            AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
            AND TraceId IN (SELECT TraceId FROM page)
          GROUP BY TenantId, TraceId
        )
      `,
      query_params: {
        tenantId: input.tenantId,
        windowStartMs: input.windowStartMs,
        windowEndMs: input.windowEndMs,
        pageLimit: input.limit,
        ...(input.searchAfter
          ? { lastTs: input.searchAfter[0], lastTraceId: input.searchAfter[1] }
          : {}),
      },
      format: "JSONEachRow",
    });

    return assignedRowsSchema
      .parse(await result.json())
      .flatMap((row) =>
        row.TopicId
          ? [
              {
                traceId: row.TraceId,
                conversationId: row.ConversationId,
                topicId: row.TopicId,
                subtopicId: row.SubTopicId,
                occurredAtMs: parseInt(row.OccurredAtMs, 10),
              },
            ]
          : [],
      )
      .toSorted((a, b) =>
        a.occurredAtMs !== b.occurredAtMs
          ? b.occurredAtMs - a.occurredAtMs
          : Number(a.traceId > b.traceId) - Number(a.traceId < b.traceId),
      );
  }

  async hasConversations(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
  }): Promise<boolean> {
    const client = await this.resolveClient(input.tenantId);
    const result = await client.query({
      query: `
        SELECT toString(count()) AS found
        FROM (
          SELECT TraceId
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
            AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
            AND Attributes['gen_ai.conversation.id'] != ''
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          LIMIT 1
        )
      `,
      query_params: {
        tenantId: input.tenantId,
        windowStartMs: input.windowStartMs,
        windowEndMs: input.windowEndMs,
      },
      format: "JSONEachRow",
    });
    return parseInt(presenceRowsSchema.parse(await result.json())[0]?.found ?? "0", 10) > 0;
  }
}
