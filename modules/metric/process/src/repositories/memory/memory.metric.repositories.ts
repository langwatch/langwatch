import type { MetricRepositories } from "../metric.repositories.ts";
import { MemoryMetricCumulativeIncreaseRepository } from "./memory.metric-cumulative-increase.repository.ts";
import { MemoryMetricDataPointAppendRepository } from "./memory.metric-data-point-append.repository.ts";
import { MemoryStoredMetricContentRepository } from "./memory.stored-metric-content.repository.ts";

/** The memory tier: the data points held in the process, with no store. */
export class MemoryMetricRepositories {
  static readonly requires = [] as const;

  static create(): MetricRepositories {
    const dataPoints = MemoryMetricDataPointAppendRepository.create();
    return {
      dataPoints,
      cumulativeIncreases: MemoryMetricCumulativeIncreaseRepository.create(dataPoints),
      storedContent: MemoryStoredMetricContentRepository.create(dataPoints),
    };
  }
}
