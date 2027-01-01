import { withoutRemovedTraces } from "@langwatch/clickhouse-client";
import { z } from "zod";

import {
  type TraceClusteringLabelWeekRow,
  type TraceClusteringSampleCounts,
  TraceClusteringSampleRepository,
  type TraceClusteringSampleRow,
  type TraceTopicAssignmentRow,
} from "../../features/topic/repositories/trace-clustering-sample.repository.ts";
import type { TraceClickHouseResolver } from "./clickhouse.trace-member-client.repository.ts";

const countsRowsSchema = z.array(
  z.object({
    total: z.string(),
    recent: z.string(),
    assigned: z.string(),
  }),
);

const pageRowsSchema = z.array(
  z.object({
    TraceId: z.string(),
    ComputedInput: z.string().nullable(),
    TopicId: z.string().nullable(),
    SubTopicId: z.string().nullable(),
    OccurredAtMs: z.string(),
  }),
);

const assignedRowsSchema = z.array(
  z.object({
    TraceId: z.string(),
    TopicId: z.string().nullable(),
    SubTopicId: z.string().nullable(),
    ConversationId: z.string().nullable(),
    OccurredAtMs: z.string(),
  }),
);

/** How many traces with a topic in some version the topic presence read checks. */
const TOPIC_CANDIDATES = 100;

const topicCandidateRowsSchema = z.array(z.object({ labelled: z.string() }));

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

/** Topic clustering's two reads of trace_summaries, as topic ran them before trace owned them. */
type TopicSets = { topicIds: readonly string[]; subtopicIds: readonly string[] };

/** A trace with no known topic: no label, or one that names a topic no longer stored. */
function unassignedCondition({ topicIds, subtopicIds }: TopicSets): string {
  const topicCondition =
    topicIds.length > 0
      ? `(argMax(TopicId, UpdatedAt) IS NULL OR argMax(TopicId, UpdatedAt) NOT IN ({topicIds:Array(String)}))`
      : "1=1";
  const subtopicCondition =
    subtopicIds.length > 0
      ? `(argMax(SubTopicId, UpdatedAt) IS NULL OR argMax(SubTopicId, UpdatedAt) NOT IN ({subtopicIds:Array(String)}))`
      : "1=1";
  return `(${topicCondition} OR ${subtopicCondition})`;
}

/** A label naming a missing topic. An empty label is the "repair tried" mark, never counted. */
const DANGLING_CONDITION = `(
  (argMax(TopicId, UpdatedAt) IS NOT NULL AND argMax(TopicId, UpdatedAt) != ''
    AND argMax(TopicId, UpdatedAt) NOT IN ({topicIds:Array(String)}))
  OR (argMax(SubTopicId, UpdatedAt) IS NOT NULL AND argMax(SubTopicId, UpdatedAt) != ''
    AND argMax(SubTopicId, UpdatedAt) NOT IN ({subtopicIds:Array(String)}))
)`;

export class ClickHouseTraceClusteringSampleRepository extends TraceClusteringSampleRepository {
  static create(options: {
    resolveClient: TraceClickHouseResolver;
  }): ClickHouseTraceClusteringSampleRepository {
    return new ClickHouseTraceClusteringSampleRepository(options.resolveClient);
  }

  private constructor(private readonly resolveClient: TraceClickHouseResolver) {
    super();
  }

  async countTraces(input: {
    tenantId: string;
    recentSinceMs: number;
    windowStartMs: number;
  }): Promise<TraceClusteringSampleCounts> {
    const client = await this.resolveClient(input.tenantId);
    // One GROUP BY pass folds each trace to its latest version; a cleared topic reads unassigned.
    const result = await client.query({
      query: `
        SELECT
          toString(count(*)) AS total,
          toString(countIf(latestOccurredAt >= fromUnixTimestamp64Milli({thirtyDaysAgo:UInt64}))) AS recent,
          toString(countIf(latestAssigned)) AS assigned
        FROM (
          SELECT
            argMax(OccurredAt, UpdatedAt) AS latestOccurredAt,
            argMax(TopicId IS NOT NULL AND TopicId != '', UpdatedAt) AS latestAssigned
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            AND OccurredAt >= fromUnixTimestamp64Milli({twelveMonthsAgo:UInt64})
          GROUP BY TenantId, TraceId
        )
      `,
      query_params: {
        tenantId: input.tenantId,
        thirtyDaysAgo: input.recentSinceMs,
        twelveMonthsAgo: input.windowStartMs,
      },
      format: "JSONEachRow",
    });

    const row = countsRowsSchema.parse(await result.json())[0];
    return {
      total: parseInt(row?.total ?? "0", 10),
      recent: parseInt(row?.recent ?? "0", 10),
      assigned: parseInt(row?.assigned ?? "0", 10),
    };
  }

  async findPageRows(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs?: number;
    unassignedFrom?: TopicSets;
    /** Only traces labelled with a missing topic; takes the place of `unassignedFrom`. */
    danglingFrom?: TopicSets;
    /** Rows per page; 2000 when absent. */
    limit?: number;
    searchAfter?: readonly [number, string];
  }): Promise<TraceClusteringSampleRow[]> {
    const windowEnd =
      input.windowEndMs === undefined
        ? "now64(3)"
        : "fromUnixTimestamp64Milli({fetchWindowEndMs:UInt64})";
    const known = input.danglingFrom ?? input.unassignedFrom;
    const topicIds = known?.topicIds ?? [];
    const subtopicIds = known?.subtopicIds ?? [];
    const pageHaving: string[] = [];

    if (input.danglingFrom) pageHaving.push(DANGLING_CONDITION);
    else if (input.unassignedFrom) pageHaving.push(unassignedCondition(input.unassignedFrom));

    if (input.searchAfter) {
      // Mixed sort (OccurredAt DESC, TraceId ASC), so a tuple comparison cannot express it.
      pageHaving.push(`(
        toUnixTimestamp64Milli(argMax(OccurredAt, UpdatedAt)) < {lastTs:UInt64}
        OR (
          toUnixTimestamp64Milli(argMax(OccurredAt, UpdatedAt)) = {lastTs:UInt64}
          AND TraceId > {lastTraceId:String}
        )
      )`);
    }

    const pageHavingClause = pageHaving.length ? `HAVING ${pageHaving.join(" AND ")}` : "";
    const client = await this.resolveClient(input.tenantId);
    // The page CTE picks keys only; no outer ORDER BY/LIMIT, which buffered full rows at 3.5 GiB.
    const result = await client.query({
      query: `
        WITH page AS (
          SELECT TraceId
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            AND OccurredAt >= fromUnixTimestamp64Milli({fetchWindowStartMs:UInt64})
            AND OccurredAt < ${windowEnd}
          GROUP BY TenantId, TraceId
          ${pageHavingClause}
          ORDER BY argMax(OccurredAt, UpdatedAt) DESC, TraceId ASC
          LIMIT {pageLimit:UInt32}
        )
        SELECT
          t.TraceId AS TraceId,
          t.ComputedInput AS ComputedInput,
          t.TopicId AS TopicId,
          t.SubTopicId AS SubTopicId,
          toString(toUnixTimestamp64Milli(t.OccurredAt)) AS OccurredAtMs
        FROM trace_summaries t
        WHERE TenantId = {tenantId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({fetchWindowStartMs:UInt64})
          AND OccurredAt < ${windowEnd}
          AND (t.TenantId, t.TraceId, t.UpdatedAt) IN (
            SELECT TenantId, TraceId, max(UpdatedAt)
            FROM trace_summaries
            WHERE TenantId = {tenantId:String}
              AND OccurredAt >= fromUnixTimestamp64Milli({fetchWindowStartMs:UInt64})
              AND OccurredAt < ${windowEnd}
              AND TraceId IN (SELECT TraceId FROM page)
            GROUP BY TenantId, TraceId
          )
      `,
      query_params: {
        tenantId: input.tenantId,
        fetchWindowStartMs: input.windowStartMs,
        ...(input.windowEndMs === undefined ? {} : { fetchWindowEndMs: input.windowEndMs }),
        pageLimit: input.limit ?? 2000,
        topicIds: topicIds.length > 0 ? [...topicIds] : ["__none__"],
        subtopicIds: subtopicIds.length > 0 ? [...subtopicIds] : ["__none__"],
        ...(input.searchAfter
          ? { lastTs: input.searchAfter[0], lastTraceId: input.searchAfter[1] }
          : {}),
      },
      format: "JSONEachRow",
      // A page holds up to 2000 heavy ComputedInput values; fewer read streams
      // keep it under the per-query memory cap.
      clickhouse_settings: { max_threads: "2" },
    });

    return pageRowsSchema.parse(await result.json()).map((row) => ({
      traceId: row.TraceId,
      computedInput: row.ComputedInput,
      topicId: row.TopicId,
      subtopicId: row.SubTopicId,
      occurredAtMs: parseInt(row.OccurredAtMs, 10),
    }));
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

  async hasTraces(input: {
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
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          LIMIT 1
        )
      `,
      query_params: input,
      format: "JSONEachRow",
    });
    return parseInt(presenceRowsSchema.parse(await result.json())[0]?.found ?? "0", 10) > 0;
  }

  /**
   * Groups only a few traces that have a topic in some version; grouping them all, as
   * {@link findAssignedRows} does, holds every trace of the window in memory.
   */
  async hasTopics(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
  }): Promise<boolean> {
    const client = await this.resolveClient(input.tenantId);
    const result = await client.query({
      query: `
        SELECT toString(
          ifNull(tupleElement(argMax(tuple(TopicId), UpdatedAt), 1), '') != ''
        ) AS labelled
        FROM trace_summaries
        WHERE TenantId = {tenantId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
          AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
          AND TraceId IN (
            SELECT DISTINCT TraceId
            FROM trace_summaries
            WHERE TenantId = {tenantId:String}
              AND OccurredAt >= fromUnixTimestamp64Milli({windowStartMs:UInt64})
              AND OccurredAt < fromUnixTimestamp64Milli({windowEndMs:UInt64})
              AND TopicId != ''
              AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            LIMIT {candidates:UInt32}
          )
        GROUP BY TenantId, TraceId
      `,
      query_params: { ...input, candidates: TOPIC_CANDIDATES },
      format: "JSONEachRow",
    });
    const candidates = topicCandidateRowsSchema.parse(await result.json());
    if (candidates.some(({ labelled }) => labelled === "1")) return true;
    if (candidates.length < TOPIC_CANDIDATES) return false;
    // Every trace checked lost its topic later: only the full read tells about the others.
    return (await this.findAssignedRows({ ...input, limit: 1 })).length > 0;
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
