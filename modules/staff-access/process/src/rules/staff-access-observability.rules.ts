/**
 * The observability functions' pure decisions (ADR-202, amendment 2026-12-04): reading Grafana's
 * ruler answer and Prometheus's matrix, writing the one PromQL shape, folding series by label.
 * Spec: modules/staff-access/specs/staff-access-functions-observability.feature
 */
import {
  STAFF_ACCESS_METRIC_LABELS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  type StaffAccessMetricName,
} from "@langwatch/staff-access-contract";
import { z } from "zod";

import type { GrafanaAlertRule } from "../channels/grafana.channel.ts";
import type { PrometheusSeries } from "../channels/prometheus.channel.ts";
import { plainWordOf } from "./staff-access-platform-function.rules.ts";

const limits = STAFF_ACCESS_OBSERVABILITY_LIMITS;

/** Text an operator wrote in Grafana, cut so one rule cannot fill an answer. */
export function cutText(value: string): string {
  return [...value].slice(0, limits.maxTextLength).join("");
}

/** The fields of a ruler rule read; everything else, queries included, is never parsed. */
const rulerAnswer = z.record(
  z.string(),
  z.array(
    z.object({
      name: z.string(),
      rules: z.array(
        z.object({
          grafana_alert: z
            .object({
              uid: z.string(),
              title: z.string(),
              is_paused: z.boolean().optional(),
              updated: z.string().optional(),
            })
            .optional(),
        }),
      ),
    }),
  ),
);

/**
 * Grafana's `/api/ruler/grafana/api/v1/rules` answer, keyed by folder, as alert rules.
 * @throws {z.ZodError} for an answer of another shape
 */
export function alertRulesOfRuler(answer: unknown): GrafanaAlertRule[] {
  const folders = rulerAnswer.parse(answer);
  return Object.entries(folders).flatMap(([folder, groups]) =>
    groups.flatMap((group) =>
      group.rules.flatMap(({ grafana_alert: rule }) =>
        rule
          ? [
              {
                uid: cutText(rule.uid),
                title: cutText(rule.title),
                folder: cutText(folder),
                ruleGroup: cutText(group.name),
                isPaused: rule.is_paused ?? false,
                updatedAt: isoOrNull(rule.updated),
              },
            ]
          : [],
      ),
    ),
  );
}

function isoOrNull(value: string | undefined): string | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms <= 0 ? null : new Date(ms).toISOString();
}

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
