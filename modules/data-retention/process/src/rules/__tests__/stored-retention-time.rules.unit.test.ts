/**
 * @vitest-environment node
 * The time a table's rows expire by, read from its definition as ClickHouse prints it.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import { describe, expect, it } from "vitest";

import { storedRetentionTimeOf } from "../stored-retention-time.rules.ts";

const rule = (time: string) =>
  `ReplicatedReplacingMergeTree('/t', '{replica}', UpdatedAt) PARTITION BY toYearWeek(Other) ` +
  `ORDER BY (TenantId) TTL toDateTime(Other) + toIntervalDay(30) TO VOLUME 'cold', ` +
  `IF(_retention_days > 0, ${time} + toIntervalDay(_retention_days), toDateTime('2106-01-01')) ` +
  "SETTINGS index_granularity = 8192";

describe("the time a table's rows expire by", () => {
  it.each([
    "toDateTime(OccurredAt)",
    "toDateTime(EventTimestamp / 1000)",
    "toDateTime(coalesce(FinishedAt, StartedAt))",
    "CreatedAt",
  ])("is %s when the delete rule says so", (time) => {
    expect(storedRetentionTimeOf({ engineFull: rule(time), partitionKey: "" })).toEqual({
      time,
      hasDeleteRule: true,
      graceDays: 0,
    });
  });

  it("names the days an id index waits past a row's own", () => {
    const engineFull =
      "AggregatingMergeTree ORDER BY (TenantId, TraceId) TTL IF((_retention_days >= 1) AND " +
      "(_retention_days <= 65534), toDateTime(ToAt) + toIntervalDay(_retention_days + 7), " +
      "toDateTime('2106-01-01'))";
    expect(storedRetentionTimeOf({ engineFull, partitionKey: "" })).toEqual({
      time: "toDateTime(ToAt)",
      hasDeleteRule: true,
      graceDays: 7,
    });
  });

  it("names the time of a rule that gives every row the same period", () => {
    const engineFull =
      "AggregatingMergeTree ORDER BY (TenantId, RequestId) TTL if(TenantId = '', " +
      "toDateTime('2106-01-01'), (toDateTime(ToAt) + toIntervalMonth(13)) + toIntervalDay(7)) " +
      "SETTINGS index_granularity = 8192";
    expect(storedRetentionTimeOf({ engineFull, partitionKey: "" })).toEqual({
      time: "toDateTime(ToAt)",
      hasDeleteRule: true,
      graceDays: 0,
    });
  });

  it.each([
    "toDateTime(StartedAt) + toIntervalDay(30)",
    "(toDateTime(StartedAt) + toIntervalMonth(1)) + toIntervalDay(7)",
  ])("does not take a rule that only moves rows after %s for a delete rule", (moment) => {
    const engineFull = `MergeTree ORDER BY TenantId TTL ${moment} TO VOLUME 'cold'`;
    expect(storedRetentionTimeOf({ engineFull, partitionKey: "" })).toEqual({
      time: null,
      hasDeleteRule: false,
      graceDays: 0,
    });
  });

  it.each([
    { partitionKey: "toYearWeek(StartedAt)", time: "StartedAt" },
    {
      partitionKey: "(TenantId, toYearWeek(toDateTime64(At / 1000, 3), 2))",
      time: "toDateTime64(At / 1000, 3)",
    },
    { partitionKey: "TenantId", time: null },
  ])("falls back to the partitions' time for $partitionKey", ({ partitionKey, time }) => {
    expect(
      storedRetentionTimeOf({ engineFull: "MergeTree ORDER BY TenantId", partitionKey }),
    ).toEqual({ time, hasDeleteRule: false, graceDays: 0 });
  });
});
