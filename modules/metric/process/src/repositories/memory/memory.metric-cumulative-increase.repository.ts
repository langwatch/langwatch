import type {
  CanonicalMetricDataPoint,
  CumulativeMetricIncrease,
  CumulativeMetricIncreasesInput,
} from "@langwatch/metric-contract";

import { MetricCumulativeIncreaseRepository } from "../metric-cumulative-increase.repository.ts";
import type { MemoryMetricDataPointAppendRepository } from "./memory.metric-data-point-append.repository.ts";

/** Cumulative increases over the points the memory append repository holds. */
export class MemoryMetricCumulativeIncreaseRepository extends MetricCumulativeIncreaseRepository {
  private constructor(private readonly dataPoints: MemoryMetricDataPointAppendRepository) {
    super();
  }

  static create(
    dataPoints: MemoryMetricDataPointAppendRepository,
  ): MemoryMetricCumulativeIncreaseRepository {
    return new MemoryMetricCumulativeIncreaseRepository(dataPoints);
  }

  async findIncreases(input: CumulativeMetricIncreasesInput): Promise<CumulativeMetricIncrease[]> {
    const bySeries = new Map<string, CanonicalMetricDataPoint[]>();
    for (const point of this.dataPoints.points()) {
      if (!isRead({ point, input })) continue;
      bySeries.set(point.seriesId, [...(bySeries.get(point.seriesId) ?? []), point]);
    }

    return [...bySeries.values()].flatMap((points) => increaseOf({ points, input }));
  }
}

function isRead({
  point,
  input,
}: {
  point: CanonicalMetricDataPoint;
  input: CumulativeMetricIncreasesInput;
}): boolean {
  return (
    point.tenantId === input.tenantId &&
    point.aggregationTemporality === "cumulative" &&
    point.valueType !== "none" &&
    point.timeUnixMs >= input.sinceMs &&
    point.timeUnixMs <= input.toMs &&
    input.attributeValues.some(
      (value) =>
        point.pointAttributesJson.includes(value) || point.resourceAttributesJson.includes(value),
    )
  );
}

function increaseOf({
  points,
  input,
}: {
  points: CanonicalMetricDataPoint[];
  input: CumulativeMetricIncreasesInput;
}): CumulativeMetricIncrease[] {
  const ordered = points.toSorted((left, right) =>
    Number(BigInt(left.timeUnixNano) - BigInt(right.timeUnixNano)),
  );
  const last = ordered.at(-1);
  if (last === undefined || last.timeUnixMs < input.fromMs) return [];

  let previous = 0;
  let increase = 0;
  for (const point of ordered) {
    const value = point.valueDouble ?? Number(point.valueInt);
    if (point.timeUnixMs >= input.fromMs) {
      increase += value >= previous ? value - previous : value;
    }
    previous = value;
  }

  return [
    {
      seriesId: last.seriesId,
      metricName: last.metricName,
      resourceAttributesJson: last.resourceAttributesJson,
      pointAttributesJson: last.pointAttributesJson,
      increase,
    },
  ];
}
