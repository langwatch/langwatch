export type PrometheusPoint = Readonly<{ atSeconds: number; value: number }>;

/** One series of a range query: its labels and its points, finite values only. */
export type PrometheusSeries = Readonly<{
  labels: ReadonlyMap<string, string>;
  points: readonly PrometheusPoint[];
}>;

/**
 * The deployment's Prometheus, read only. The query is written by staff access, never taken
 * from a caller. Every operation throws `StaffObservabilityStoreUnavailableError` with a reason
 * code, never Prometheus's own words.
 */
export interface PrometheusChannel {
  queryRange(
    input: Readonly<{
      query: string;
      startSeconds: number;
      endSeconds: number;
      stepSeconds: number;
    }>,
  ): Promise<readonly PrometheusSeries[]>;
}
