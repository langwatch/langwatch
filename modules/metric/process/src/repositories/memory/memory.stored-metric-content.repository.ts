import { type CountedFieldGroup } from "@langwatch/data-privacy-contract";

import {
  StoredMetricContentRepository,
  type StoredMetricContentSearch,
} from "../stored-metric-content.repository.ts";
import type { MemoryMetricDataPointAppendRepository } from "./memory.metric-data-point-append.repository.ts";

/** The count over the points the memory append repository holds, one group per point. */
export class MemoryStoredMetricContentRepository extends StoredMetricContentRepository {
  private constructor(
    private readonly dataPoints: Pick<MemoryMetricDataPointAppendRepository, "points">,
  ) {
    super();
  }

  static create(
    dataPoints: Pick<MemoryMetricDataPointAppendRepository, "points">,
  ): MemoryStoredMetricContentRepository {
    return new MemoryStoredMetricContentRepository(dataPoints);
  }

  async countFieldGroups({
    tenantId,
    filter,
    since,
    changedAt,
  }: StoredMetricContentSearch): Promise<CountedFieldGroup[]> {
    const counted = new Map(
      this.dataPoints
        .points()
        .filter((point) => point.tenantId === tenantId && point.timeUnixMs >= since)
        .map((point) => [point.pointId, point]),
    );
    return [...counted.values()].flatMap((point): CountedFieldGroup[] => {
      const bases = point.pointAttributeKeys.map((key) => key.replace(/\.\d+(?:\..*)?$/, ""));
      const fieldNames = [...new Set(bases)]
        .filter((field) => filter.metricFields.includes(field))
        .toSorted();
      if (fieldNames.length === 0) return [];
      return [
        {
          signal: "metric",
          scopeName: point.scopeName,
          recordName: point.metricName,
          fieldNames,
          hasBody: false,
          records: 1,
          recordsSinceChange: point.timeUnixMs >= changedAt ? 1 : 0,
          oldestAt: point.timeUnixMs,
        },
      ];
    });
  }
}
