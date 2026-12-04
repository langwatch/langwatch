/**
 * platform.metric_rate's pure decisions (ADR-202, amendment 2026-12-04): reading Prometheus's
 * matrix, writing the one PromQL shape, folding series by label.
 * Spec: modules/staff-access/specs/staff-access-functions-observability.feature
 */
import {
  STAFF_ACCESS_METRIC_LABELS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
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

/** The only PromQL platform.metric_rate sends; every part comes from the allowlist. */
export function metricRateQuery({
  metric,
  rateSeconds,
}: {
  metric: StaffAccessMetricName;
  rateSeconds: number;
}): string {
  const label = STAFF_ACCESS_METRIC_LABELS[metric];
  return `sum by (${label}) (rate(${metric}[${durationOf(rateSeconds)}]))`;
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
 * Series by their value of `label`: one carrying any other label is withheld, a value that is
 * not a plain word reads as "other", a series without the label as "unset", and series that
 * share a value are summed point by point.
 */
export function foldSeries({
  series,
  label,
}: {
  series: readonly PrometheusSeries[];
  label: string;
}): { rows: FoldedSeries[]; withheld: number } {
  const byValue = new Map<string, Map<number, number>>();
  let withheld = 0;
  for (const one of series) {
    if ([...one.labels.keys()].some((key) => key !== label)) {
      withheld += 1;
      continue;
    }
    const raw = one.labels.get(label);
    const labelValue = raw === undefined || raw === "" ? "unset" : plainWordOf(raw);
    const points = byValue.get(labelValue) ?? new Map<number, number>();
    for (const point of one.points) {
      points.set(point.atSeconds, (points.get(point.atSeconds) ?? 0) + point.value);
    }
    byValue.set(labelValue, points);
  }
  const rows = [...byValue.entries()].map(([labelValue, points]) => ({ labelValue, points }));
  return { rows, withheld };
}
