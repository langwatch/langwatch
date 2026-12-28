import { COUNT_SETTINGS, type ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  PRIVACY_DROPPED_MARKER_ATTR,
  type CountedFieldGroup,
} from "@langwatch/data-privacy-contract";

import {
  StoredLogContentRepository,
  type StoredLogContentSearch,
} from "../stored-log-content.repository.ts";

/** One read's bounds: it answers a person, beside the server's own work. */
const READ_SETTINGS = { ...COUNT_SETTINGS, max_threads: 2 };

const GROUP_CAP = 5000;

type GroupRow = {
  RecordScope: string;
  RecordName: string;
  HasBody: number;
  FieldNames: string[];
  Records: number | string;
  RecordsSinceChange: number | string;
  OldestAtMs: number | string;
};

/** An entry of a list spelled out by index, `llm.input_messages.0.role`, reads as the list. */
const COUNT_FIELD_GROUPS = String.raw`
  SELECT
    ScopeName AS RecordScope,
    EventName AS RecordName,
    BodyType != 'empty' AS HasBody,
    HasBody AND (
      EventName IN {bodyEvents:Array(String)} OR ScopeName IN {bodyScopes:Array(String)}
    ) AS IsContentBody,
    arraySort(arrayDistinct(arrayFilter(
      field -> has({fields:Array(String)}, field),
      arrayMap(key -> replaceRegexpOne(key, '\\.[0-9]+(\\..*)?$', ''), AttributeKeys)
    ))) AS FieldNames,
    uniqExact(RecordId) AS Records,
    uniqExactIf(RecordId, TimeUnixMs >= fromUnixTimestamp64Milli({changedAt:Int64})) AS RecordsSinceChange,
    toUnixTimestamp64Milli(min(TimeUnixMs)) AS OldestAtMs
  FROM log_records
  WHERE TenantId = {tenantId:String}
    AND TimeUnixMs >= fromUnixTimestamp64Milli({since:Int64})
    AND NOT has(AttributeKeys, {appliedMarker:String})
    AND (
      hasAny(AttributeKeys, {fields:Array(String)})
      OR arrayExists(key -> match(key, '\\.[0-9]+(\\.|$)'), AttributeKeys)
      OR IsContentBody
    )
  GROUP BY RecordScope, RecordName, HasBody, IsContentBody, FieldNames
  HAVING (notEmpty(FieldNames) OR IsContentBody)
  LIMIT {groupLimit:UInt32}
`;

/** The count over `log_records`; a record sent twice counts once. */
export class ClickHouseStoredLogContentRepository extends StoredLogContentRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseStoredLogContentRepository {
    return new ClickHouseStoredLogContentRepository(clickhouse);
  }

  async countFieldGroups({
    tenantId,
    filter,
    since,
    changedAt,
  }: StoredLogContentSearch): Promise<CountedFieldGroup[]> {
    const { rows } = await this.clickhouse.query<GroupRow>({
      tenantId,
      table: "log_records",
      kind: "read",
      sql: COUNT_FIELD_GROUPS,
      params: {
        tenantId,
        since,
        changedAt,
        fields: filter.logFields,
        bodyEvents: filter.bodyEvents,
        bodyScopes: filter.bodyScopes,
        appliedMarker: PRIVACY_DROPPED_MARKER_ATTR,
        groupLimit: GROUP_CAP + 1,
      },
      settings: READ_SETTINGS,
      retryOnTimeout: false,
    });
    if (rows.length > GROUP_CAP) {
      throw new Error(`More than ${GROUP_CAP} groups of log records hold a field to count`);
    }
    return rows.map((row) => ({
      signal: "log",
      scopeName: row.RecordScope,
      recordName: row.RecordName,
      fieldNames: row.FieldNames,
      hasBody: Boolean(row.HasBody),
      records: Number(row.Records),
      recordsSinceChange: Number(row.RecordsSinceChange),
      oldestAt: Number(row.OldestAtMs),
    }));
  }
}
