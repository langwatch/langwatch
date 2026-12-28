import { COUNT_SETTINGS, type ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { CountedFieldGroup } from "@langwatch/data-privacy-contract";

import {
  StoredMetricContentRepository,
  type StoredMetricContentSearch,
} from "../stored-metric-content.repository.ts";

/** One read's bounds: it answers a person, beside the server's own work. */
const READ_SETTINGS = { ...COUNT_SETTINGS, max_threads: 2 };

const GROUP_CAP = 5000;

type GroupRow = {
  RecordScope: string;
  RecordName: string;
  FieldNames: string[];
  Records: number | string;
  RecordsSinceChange: number | string;
  OldestAtMs: number | string;
};

/** An entry of a list spelled out by index, `llm.input_messages.0.role`, reads as the list. */
const COUNT_FIELD_GROUPS = String.raw`
  SELECT
    ScopeName AS RecordScope,
    MetricName AS RecordName,
    arraySort(arrayDistinct(arrayFilter(
      field -> has({fields:Array(String)}, field),
      arrayMap(key -> replaceRegexpOne(key, '\\.[0-9]+(\\..*)?$', ''), PointAttributeKeys)
    ))) AS FieldNames,
    uniqExact(PointId) AS Records,
    uniqExactIf(PointId, TimeUnixMs >= fromUnixTimestamp64Milli({changedAt:Int64})) AS RecordsSinceChange,
    toUnixTimestamp64Milli(min(TimeUnixMs)) AS OldestAtMs
  FROM metric_data_points
  WHERE TenantId = {tenantId:String}
    AND TimeUnixMs >= fromUnixTimestamp64Milli({since:Int64})
    AND (
      hasAny(PointAttributeKeys, {fields:Array(String)})
      OR arrayExists(key -> match(key, '\\.[0-9]+(\\.|$)'), PointAttributeKeys)
    )
  GROUP BY RecordScope, RecordName, FieldNames
  HAVING notEmpty(FieldNames)
  LIMIT {groupLimit:UInt32}
`;

/** The count over `metric_data_points`; a record sent twice counts once. */
export class ClickHouseStoredMetricContentRepository extends StoredMetricContentRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseStoredMetricContentRepository {
    return new ClickHouseStoredMetricContentRepository(clickhouse);
  }

  async countFieldGroups({
    tenantId,
    filter,
    since,
    changedAt,
  }: StoredMetricContentSearch): Promise<CountedFieldGroup[]> {
    const { rows } = await this.clickhouse.query<GroupRow>({
      tenantId,
      table: "metric_data_points",
      kind: "read",
      sql: COUNT_FIELD_GROUPS,
      params: {
        tenantId,
        since,
        changedAt,
        fields: filter.metricFields,
        groupLimit: GROUP_CAP + 1,
      },
      settings: READ_SETTINGS,
      retryOnTimeout: false,
    });
    if (rows.length > GROUP_CAP) {
      throw new Error(`More than ${GROUP_CAP} groups of metric points hold a field to count`);
    }
    return rows.map((row) => ({
      signal: "metric",
      scopeName: row.RecordScope,
      recordName: row.RecordName,
      fieldNames: row.FieldNames,
      hasBody: false,
      records: Number(row.Records),
      recordsSinceChange: Number(row.RecordsSinceChange),
      oldestAt: Number(row.OldestAtMs),
    }));
  }
}
