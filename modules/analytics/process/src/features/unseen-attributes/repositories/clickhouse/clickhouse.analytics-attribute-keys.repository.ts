import {
  QueryMemoryExceededError,
  QueryScanLimitExceededError,
  QueryTimeoutError,
} from "@langwatch/analytics-contract";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { Instant } from "@langwatch/time";

import { translatingQueryFailures } from "../../../../repositories/clickhouse/clickhouse.query-error-translation.mapper.ts";
import type {
  AttributeMapKeys,
  AttributeMapName,
} from "../../rules/langwatch-ql-attribute-reads.rules.ts";
import { AnalyticsAttributeKeysRepository } from "../analytics-attribute-keys.repository.ts";

/** The stored column each map is served from, and the partition column that bounds its read. */
export const ATTRIBUTE_MAP_SOURCES: Record<
  AttributeMapName,
  Readonly<{ table: string; column: string; timeColumn: string }>
> = {
  trace: { table: "trace_summaries", column: "Attributes", timeColumn: "OccurredAt" },
  span: { table: "stored_spans", column: "SpanAttributes", timeColumn: "StartTime" },
  resource: { table: "stored_spans", column: "ResourceAttributes", timeColumn: "StartTime" },
};

/** `throw`, never `break`: a partial read would call a carried key missing. */
const READ_LIMITS = {
  max_execution_time: 10,
  timeout_overflow_mode: "throw",
  max_rows_to_read: 50_000_000,
  read_overflow_mode: "throw",
  max_memory_usage: String(2 * 1024 * 1024 * 1024),
};

type CarriedRow = {
  map: string;
  rowCount: string | number;
  carried: readonly (string | number | boolean)[];
};

/** One map's row: whether each key is carried, in the order asked. */
function mapSelect({ map, keys }: AttributeMapKeys): string {
  const { table, column, timeColumn } = ATTRIBUTE_MAP_SOURCES[map];
  // The keys subcolumn alone: `mapContains` on the whole map could load its values.
  const carried = keys.map((_, index) => `max(has(${column}.keys, {${map}Key${index}:String}))`);
  return `
        SELECT '${map}' AS map, count() AS rowCount, [${carried.join(", ")}] AS carried
        FROM ${table}
        WHERE TenantId = {tenantId:String}
          AND ${timeColumn} >= fromUnixTimestamp64Milli({sinceMs:Int64})
          AND ${timeColumn} < fromUnixTimestamp64Milli({untilMs:Int64})`;
}

function isPastCap(error: unknown): boolean {
  return (
    error instanceof QueryTimeoutError ||
    error instanceof QueryScanLimitExceededError ||
    error instanceof QueryMemoryExceededError
  );
}

/**
 * Asks for every key in one statement. Superseded row versions count too: collapsing them costs
 * more and could only turn a carried key into a missing one.
 */
export class ClickHouseAnalyticsAttributeKeysRepository extends AnalyticsAttributeKeysRepository {
  static create(clickhouse: ClickHouseQueryClient): ClickHouseAnalyticsAttributeKeysRepository {
    return new ClickHouseAnalyticsAttributeKeysRepository(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  async findCarriedKeys(input: {
    projectId: string;
    maps: readonly AttributeMapKeys[];
    since: Instant;
    until: Instant;
  }): Promise<AttributeMapKeys[]> {
    const [first] = input.maps;
    if (!first) return [];
    const keyParams = input.maps.flatMap(({ map, keys }) =>
      keys.map((key, index) => [`${map}Key${index}`, key] as const),
    );
    let rows: CarriedRow[];
    try {
      ({ rows } = await translatingQueryFailures(() =>
        this.clickhouse.query<CarriedRow>({
          tenantId: input.projectId,
          table: ATTRIBUTE_MAP_SOURCES[first.map].table,
          sql: input.maps.map(mapSelect).join("\n        UNION ALL"),
          params: {
            tenantId: input.projectId,
            sinceMs: input.since.epochMilliseconds,
            untilMs: input.until.epochMilliseconds,
            ...Object.fromEntries(keyParams),
          },
          settings: READ_LIMITS,
          retryOnTimeout: false,
        }),
      ));
    } catch (error) {
      if (isPastCap(error)) return [];
      throw error;
    }
    return input.maps.flatMap(({ map, keys }) => {
      const row = rows.find((each) => each.map === map);
      if (!row || Number(row.rowCount) === 0) return [];
      return [{ map, keys: keys.filter((_, index) => Number(row.carried[index]) !== 0) }];
    });
  }
}
