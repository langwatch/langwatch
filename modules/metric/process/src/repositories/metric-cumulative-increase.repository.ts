import type {
  CumulativeMetricIncrease,
  CumulativeMetricIncreasesInput,
} from "@langwatch/metric-contract";

/** Reads what a tenant's cumulative number series added inside a period. */
export abstract class MetricCumulativeIncreaseRepository {
  /**
   * The last value before the period is the baseline, and a value below the one before it means
   * the exporter restarted from zero. A series with no point inside the period is left out.
   */
  abstract findIncreases(
    input: CumulativeMetricIncreasesInput,
  ): Promise<CumulativeMetricIncrease[]>;
}
