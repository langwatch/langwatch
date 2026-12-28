import { COUNT_SETTINGS, type ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { StoredSpanContentCount } from "@langwatch/trace-contract";

import {
  TraceStoredContentRepository,
  type StoredSpanContentSearch,
} from "../trace-stored-content.repository.ts";

/** One read's bounds: it answers a person, beside the server's own work. */
const READ_SETTINGS = { ...COUNT_SETTINGS, max_threads: 2 };

type CountRow = {
  Spans: number | string;
  SpansSinceChange: number | string;
  OldestAtMs: number | string;
};

/** A place as a condition over the maps' key columns alone, so no attribute's text is read. */
function placeCondition(eventName: string | null, at: number): string {
  const holdsKeys =
    eventName === null
      ? `hasAny(SpanAttributes.keys, {keys${at}:Array(String)})`
      : `arrayExists(
          (name, keys) -> name = {event${at}:String} AND hasAny(keys, {keys${at}:Array(String)}),
          \`Events.Name\`,
          \`Events.Attributes.keys\`
        )`;
  return `(SpanName = {span${at}:String} AND ${holdsKeys})`;
}

/** The count over `stored_spans`, bounded by its weekly partitions. */
export class ClickHouseTraceStoredContentRepository extends TraceStoredContentRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceStoredContentRepository {
    return new ClickHouseTraceStoredContentRepository(clickhouse);
  }

  async countSpans({
    tenantId,
    places,
    since,
    changedAt,
  }: StoredSpanContentSearch): Promise<StoredSpanContentCount> {
    if (places.length === 0) return { records: 0, recordsSinceChange: 0, oldestAt: null };
    const { rows } = await this.clickhouse.query<CountRow>({
      tenantId,
      table: "stored_spans",
      kind: "read",
      sql: `
        SELECT
          uniqExact(TraceId, SpanId) AS Spans,
          uniqExactIf(
            (TraceId, SpanId),
            StartTime >= fromUnixTimestamp64Milli({changedAt:Int64})
          ) AS SpansSinceChange,
          toUnixTimestamp64Milli(min(StartTime)) AS OldestAtMs
        FROM stored_spans
        WHERE TenantId = {tenantId:String}
          AND StartTime >= fromUnixTimestamp64Milli({since:Int64})
          AND SpanName IN {spanNames:Array(String)}
          AND (${places.map(({ eventName }, at) => placeCondition(eventName, at)).join(" OR ")})
      `,
      params: {
        tenantId,
        since,
        changedAt,
        spanNames: [...new Set(places.map(({ spanName }) => spanName))],
        ...Object.fromEntries(
          places.flatMap(({ spanName, eventName, keys }, at) => [
            [`span${at}`, spanName],
            [`keys${at}`, keys],
            ...(eventName === null ? [] : [[`event${at}`, eventName]]),
          ]),
        ),
      },
      settings: READ_SETTINGS,
      retryOnTimeout: false,
    });
    const records = Number(rows[0]?.Spans ?? 0);
    return {
      records,
      recordsSinceChange: Number(rows[0]?.SpansSinceChange ?? 0),
      oldestAt: records === 0 ? null : Number(rows[0]?.OldestAtMs),
    };
  }
}
