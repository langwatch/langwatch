/**
 * platform.metric_rate's pure decisions (ADR-202, amendments 2026-12-04 and 2026-12-09): reading
 * Prometheus's matrix, writing the fixed PromQL shapes, folding series by their labels.
 * Spec: modules/staff-access/specs/staff-access-functions-observability.feature
 */
import {
  STAFF_ACCESS_METRICS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  type StaffAccessMetric,
  type StaffAccessMetricName,
} from "@langwatch/staff-access-contract";
import { z } from "zod";

import type { PrometheusSeries } from "../channels/prometheus.channel.ts";
import { plainWordOf } from "./staff-access-platform-function.rules.ts";

const limits = STAFF_ACCESS_OBSERVABILITY_LIMITS;

const matrixAnswer = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.literal("matrix"),
    result: z.array(
      z.object({
        metric: z.record(z.string(), z.string()),
        values: z.array(z.tuple([z.number(), z.string()])),
      }),
    ),
  }),
});

/**
 * Prometheus's `/api/v1/query_range` answer as series; NaN and infinite points are left out.
 * @throws {z.ZodError} for an answer of another shape
 */
export function seriesOfMatrix(answer: unknown): PrometheusSeries[] {
  return matrixAnswer.parse(answer).data.result.map((series) => ({
    labels: new Map(Object.entries(series.metric)),
    points: series.values.flatMap(([atSeconds, text]) => {
      const value = Number(text);
      return Number.isFinite(value) ? [{ atSeconds, value }] : [];
    }),
  }));
}

/** The range each point's `rate()` reads: the step, and never under five minutes. */
export function rateSecondsOf(stepSeconds: number): number {
  return Math.max(stepSeconds, limits.minRateSeconds);
}

/** The labels a metric's series are grouped by, joined by "/" as the answer names them. */
export function labelOf(metric: StaffAccessMetricName): string {
  return STAFF_ACCESS_METRICS[metric].labels.join("/");
}

/** The only PromQL platform.metric_rate sends for a counter; all of it from the allowlist. */
export function metricRateQuery({
  metric,
  rateSeconds,
}: {
  metric: StaffAccessMetricName;
  rateSeconds: number;
}): string {
  const by = STAFF_ACCESS_METRICS[metric].labels.join(", ");
  return `sum by (${by}) (rate(${metric}[${durationOf(rateSeconds)}]))`;
}

/** Which figure of a histogram a query answers. */
export type HistogramFigure = "count" | "p50Ms" | "p99Ms" | "maxBucketMs";

const QUANTILE_OF: Readonly<Record<Exclude<HistogramFigure, "count">, string>> = {
  p50Ms: "0.5",
  p99Ms: "0.99",
  // At 1, Prometheus answers the upper bound of the bucket holding the slowest observation.
  maxBucketMs: "1",
};

/** The only PromQL platform.metric_rate sends for each histogram figure; all from the allowlist. */
export function histogramQueries({
  metric,
  rateSeconds,
}: {
  metric: StaffAccessMetricName;
  rateSeconds: number;
}): Record<HistogramFigure, string> {
  const declared: StaffAccessMetric = STAFF_ACCESS_METRICS[metric];
  const by = declared.labels.join(", ");
  const range = durationOf(rateSeconds);
  const only = declared.only
    ? `{${declared.only.label}=~"${declared.only.values.map(regexQuoted).join("|")}"}`
    : "";
  const bucketRate = `sum by (le, ${by}) (rate(${metric}_bucket${only}[${range}]))`;
  return {
    count: `sum by (${by}) (increase(${metric}_count${only}[${range}]))`,
    p50Ms: `histogram_quantile(${QUANTILE_OF.p50Ms}, ${bucketRate})`,
    p99Ms: `histogram_quantile(${QUANTILE_OF.p99Ms}, ${bucketRate})`,
    maxBucketMs: `histogram_quantile(${QUANTILE_OF.maxBucketMs}, ${bucketRate})`,
  };
}

function regexQuoted(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
}

/** Whole minutes as `5m`, anything else as seconds. */
function durationOf(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}

export type FoldedSeries = Readonly<{
  labelValue: string;
  points: ReadonlyMap<number, number>;
}>;

/**
 * Series by their values of `labels`, joined by "/": one carrying any other label is withheld, a
 * value that is not a plain word nor one of `known` reads as "other", a missing one as "unset".
 * Series that share a value are combined point by point: summed, or the larger kept.
 */
export function foldSeries({
  series,
  labels,
  known = [],
  combine = "sum",
}: {
  series: readonly PrometheusSeries[];
  labels: readonly string[];
  known?: readonly string[];
  combine?: "sum" | "max";
}): { rows: FoldedSeries[]; withheld: number } {
  const byValue = new Map<string, Map<number, number>>();
  let withheld = 0;
  for (const one of series) {
    const keys = [...one.labels.keys()];
    if (keys.some((key) => !labels.includes(key))) {
      withheld += 1;
      continue;
    }
    const labelValue = labels.map((label) => wordOf(one.labels.get(label), known)).join("/");
    const points = byValue.get(labelValue) ?? new Map<number, number>();
    addPoints({ into: points, points: one.points, combine });
    byValue.set(labelValue, points);
  }
  const rows = [...byValue.entries()].map(([labelValue, points]) => ({ labelValue, points }));
  return { rows, withheld };
}

function wordOf(raw: string | undefined, known: readonly string[]): string {
  if (raw === undefined || raw === "") return "unset";
  return known.includes(raw) ? raw : plainWordOf(raw);
}

function addPoints({
  into,
  points,
  combine,
}: {
  into: Map<number, number>;
  points: PrometheusSeries["points"];
  combine: "sum" | "max";
}): void {
  for (const point of points) {
    const before = into.get(point.atSeconds);
    if (before === undefined) into.set(point.atSeconds, point.value);
    else if (combine === "sum") into.set(point.atSeconds, before + point.value);
    else into.set(point.atSeconds, Math.max(before, point.value));
  }
}

export type HistogramRow = Readonly<{ labelValue: string; times: number[] } & PerStep>;
type PerStep = Record<HistogramFigure, (number | null)[]>;

/**
 * Each figure's folded series lined up by label value and time: the times any figure answered,
 * and null for a figure that has no point there.
 */
export function histogramRows(
  figures: Readonly<Record<HistogramFigure, readonly FoldedSeries[]>>,
): HistogramRow[] {
  const names = Object.keys(figures) as HistogramFigure[];
  const labelValues = new Set(names.flatMap((name) => figures[name].map((row) => row.labelValue)));
  return [...labelValues].map((labelValue) => {
    const pointsOf = Object.fromEntries(
      names.map((name) => [
        name,
        figures[name].find((row) => row.labelValue === labelValue)?.points ?? new Map(),
      ]),
    ) as Record<HistogramFigure, ReadonlyMap<number, number>>;
    const times = [...new Set(names.flatMap((name) => [...pointsOf[name].keys()]))].toSorted(
      (a, b) => a - b,
    );
    const perStep = (name: HistogramFigure) =>
      times.map((atSeconds) => pointsOf[name].get(atSeconds) ?? null);
    return {
      labelValue,
      times,
      count: perStep("count"),
      p50Ms: perStep("p50Ms"),
      p99Ms: perStep("p99Ms"),
      maxBucketMs: perStep("maxBucketMs"),
    };
  });
}
