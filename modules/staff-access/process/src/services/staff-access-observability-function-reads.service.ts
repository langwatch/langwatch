import {
  STAFF_ACCESS_METRIC_LABEL,
  STAFF_ACCESS_METRICS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  StaffObservabilityNotConfiguredError,
  isStaffAccessCounter,
  type STAFF_ACCESS_OBSERVABILITY_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
  type StaffAccessMetric,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { PrometheusChannel } from "../channels/prometheus.channel.ts";
import type { StaffAccessChannels } from "../channels/staff-access.channels.ts";
import {
  isoOfMs,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import {
  foldSeries,
  histogramQueries,
  histogramRows,
  metricRateQuery,
  rateSecondsOf,
  type FoldedSeries,
  type HistogramFigure,
} from "../rules/staff-access-observability.rules.ts";

type ObservabilityReadsDeps = Readonly<{
  channels: Pick<StaffAccessChannels, "prometheus">;
}>;

type MetricRateOutput = StaffAccessFunctionOutput<"platform.metric_rate">;
type Range = Readonly<{ startSeconds: number; endSeconds: number; stepSeconds: number }>;

const limits = STAFF_ACCESS_OBSERVABILITY_LIMITS;
const FIGURES: readonly HistogramFigure[] = ["count", "p50Ms", "p99Ms", "maxBucketMs"];

/** The observability function's read: an allowlisted counter's rate or histogram's figures. */
export class StaffAccessObservabilityFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_OBSERVABILITY_FUNCTIONS>;

  private constructor(private readonly deps: ObservabilityReadsDeps) {
    this.reads = {
      "platform.metric_rate": (call) => this.metricRate(call),
    };
  }

  static create(deps: ObservabilityReadsDeps): StaffAccessObservabilityFunctionReadsService {
    return new StaffAccessObservabilityFunctionReadsService(deps);
  }

  /** @throws {StaffObservabilityNotConfiguredError} when Prometheus's address is unset */
  private async metricRate({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"platform.metric_rate">;
    at: Instant;
  }): Promise<MetricRateOutput> {
    const prometheus = this.deps.channels.prometheus;
    if (!prometheus.configured) {
      throw new StaffObservabilityNotConfiguredError({ store: "prometheus" });
    }
    const windowSeconds = input.windowSeconds ?? limits.defaultWindowSeconds;
    const stepSeconds = input.stepSeconds ?? limits.defaultStepSeconds;
    const until = input.until ? Temporal.Instant.from(input.until) : at;
    const endSeconds = Math.floor(until.epochMilliseconds / 1000);
    const range = { startSeconds: endSeconds - windowSeconds, endSeconds, stepSeconds };
    const rateSeconds = rateSecondsOf(stepSeconds);
    const declared: StaffAccessMetric = STAFF_ACCESS_METRICS[input.metric];
    const page = <Row extends { labelValue: string }>(rows: Row[]) =>
      pageOf({
        rows,
        keyOf: (row) => row.labelValue,
        name: "platform.metric_rate",
        limit: input.limit ?? limits.maxSeries,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      });
    const common = {
      from: isoOfMs(range.startSeconds * 1000),
      until: isoOfMs(endSeconds * 1000),
      stepSeconds,
      rateSeconds,
    };

    const metric = input.metric;
    if (isStaffAccessCounter(metric)) {
      const series = await prometheus.channel.queryRange({
        query: metricRateQuery({ metric, rateSeconds }),
        ...range,
      });
      const folded = foldSeries({
        series,
        labels: declared.labels,
        codeNames: declared.codeNames ?? [],
      });
      const rows = folded.rows.map((row) => {
        const points = [...row.points.entries()].toSorted(([a], [b]) => a - b);
        return {
          labelValue: row.labelValue,
          times: points.map(([atSeconds]) => isoOfMs(atSeconds * 1000)),
          perSecond: points.map(([, value]) => value),
        };
      });
      return {
        kind: "counter",
        metric,
        label: STAFF_ACCESS_METRIC_LABEL[metric],
        ...common,
        withheldSeries: folded.withheld,
        series: page(rows),
      };
    }

    const histogram = await this.histogramFigures({
      channel: prometheus.channel,
      declared,
      queries: histogramQueries({ metric, rateSeconds }),
      range,
    });
    const rows = histogramRows(histogram.figures).map((row) => ({
      ...row,
      times: row.times.map((atSeconds) => isoOfMs(atSeconds * 1000)),
    }));
    return {
      kind: "histogram",
      metric,
      label: STAFF_ACCESS_METRIC_LABEL[metric],
      ...common,
      withheldSeries: histogram.withheld,
      series: page(rows),
    };
  }

  /** Each figure's query, asked at once; a series withheld by any figure is counted once. */
  private async histogramFigures({
    channel,
    declared,
    queries,
    range,
  }: {
    channel: PrometheusChannel;
    declared: StaffAccessMetric;
    queries: Record<HistogramFigure, string>;
    range: Range;
  }): Promise<{ figures: Record<HistogramFigure, FoldedSeries[]>; withheld: number }> {
    const answered = await Promise.all(
      FIGURES.map(async (figure) => {
        const series = await channel.queryRange({ query: queries[figure], ...range });
        const folded = foldSeries({
          series,
          labels: declared.labels,
          known: declared.only?.values ?? [],
          combine: figure === "count" ? "sum" : "max",
        });
        return [figure, folded] as const;
      }),
    );
    return {
      figures: Object.fromEntries(
        answered.map(([figure, folded]) => [figure, folded.rows]),
      ) as Record<HistogramFigure, FoldedSeries[]>,
      withheld: Math.max(...answered.map(([, folded]) => folded.withheld)),
    };
  }
}
