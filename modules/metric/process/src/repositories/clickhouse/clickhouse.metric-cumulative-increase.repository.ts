import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type {
  CumulativeMetricIncrease,
  CumulativeMetricIncreasesInput,
} from "@langwatch/metric-contract";

import { MetricCumulativeIncreaseRepository } from "../metric-cumulative-increase.repository.ts";

/** The cumulative series seen since the period began that carry one of the attribute values. */
const SERIES_QUERY = `
  SELECT
    SeriesId,
    any(MetricName) AS MetricName,
    any(ResourceAttributesJson) AS ResourceAttributesJson,
    any(PointAttributesJson) AS PointAttributesJson
  FROM metric_series
  WHERE TenantId = {tenantId:String}
    AND AggregationTemporality = 'cumulative'
    AND LastSeenAt >= fromUnixTimestamp64Milli({fromMs:Int64})
    AND arrayExists(
      value -> position(metric_series.PointAttributesJson, value) > 0
        OR position(metric_series.ResourceAttributesJson, value) > 0,
      {attributeValues:Array(String)}
    )
  GROUP BY SeriesId
`;

/**
 * Every point before the period collapses into one baseline row (At = 0) holding the newest of
 * them, and the points inside keep their own time; argMax also drops a re-delivered copy.
 */
const VALUES_QUERY = `
  SELECT
    SeriesId,
    if(TimeUnixMs < fromUnixTimestamp64Milli({fromMs:Int64}), toUInt64(0), TimeUnixNano) AS At,
    argMax(
      coalesce(ValueDouble, toFloat64(ValueInt), 0.),
      tuple(TimeUnixNano, DedupVersion)
    ) AS Value
  FROM metric_data_points
  WHERE TenantId = {tenantId:String}
    AND TimeUnixMs >= fromUnixTimestamp64Milli({sinceMs:Int64})
    AND TimeUnixMs <= fromUnixTimestamp64Milli({toMs:Int64})
    AND AggregationTemporality = 'cumulative'
    AND ValueType != 'none'
    AND SeriesId IN (SELECT SeriesId FROM series)
  GROUP BY SeriesId, At
`;

const INCREASES_QUERY = `
  WITH series AS (${SERIES_QUERY})
  SELECT
    toString(series.SeriesId) AS SeriesId,
    series.MetricName AS MetricName,
    series.ResourceAttributesJson AS ResourceAttributesJson,
    series.PointAttributesJson AS PointAttributesJson,
    increases.Increase AS Increase
  FROM (
    SELECT SeriesId, sum(if(Value >= Previous, Value - Previous, Value)) AS Increase
    FROM (
      SELECT
        SeriesId,
        At,
        Value,
        lagInFrame(Value, 1, 0.) OVER (
          PARTITION BY SeriesId ORDER BY At ASC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS Previous
      FROM (${VALUES_QUERY})
    )
    WHERE At > 0
    GROUP BY SeriesId
  ) AS increases
  INNER JOIN series ON series.SeriesId = increases.SeriesId
`;

/** Cumulative increases over `metric_data_points`, which keeps every point of a series. */
export class ClickHouseMetricCumulativeIncreaseRepository extends MetricCumulativeIncreaseRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseMetricCumulativeIncreaseRepository {
    return new ClickHouseMetricCumulativeIncreaseRepository(clickhouse);
  }

  async findIncreases({
    tenantId,
    attributeValues,
    sinceMs,
    fromMs,
    toMs,
  }: CumulativeMetricIncreasesInput): Promise<CumulativeMetricIncrease[]> {
    if (attributeValues.length === 0) return [];
    const { rows } = await this.clickhouse.query<{
      SeriesId: string;
      MetricName: string;
      ResourceAttributesJson: string;
      PointAttributesJson: string;
      Increase: number;
    }>({
      tenantId,
      table: "metric_data_points",
      kind: "read",
      sql: INCREASES_QUERY,
      params: { tenantId, attributeValues: [...attributeValues], sinceMs, fromMs, toMs },
    });

    return rows.map((row) => ({
      seriesId: row.SeriesId,
      metricName: row.MetricName,
      resourceAttributesJson: row.ResourceAttributesJson,
      pointAttributesJson: row.PointAttributesJson,
      increase: Number(row.Increase),
    }));
  }
}
