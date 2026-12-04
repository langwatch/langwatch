/**
 * The observability ops functions (ADR-202, amendment 2026-12-04): Grafana's alert rules by
 * title and state, and the rate of an allowlisted Prometheus counter. No query text either way.
 * Spec: modules/staff-access/specs/staff-access-functions-observability.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

export const STAFF_ACCESS_OBSERVABILITY_LIMITS = {
  minWindowSeconds: 5 * 60,
  maxWindowSeconds: 7 * 24 * 60 * 60,
  defaultWindowSeconds: 60 * 60,
  minStepSeconds: 60,
  maxStepSeconds: 24 * 60 * 60,
  defaultStepSeconds: 5 * 60,
  /** The shortest range `rate()` reads, so a point holds more than one scrape. */
  minRateSeconds: 5 * 60,
  maxPoints: 1_000,
  maxSeries: 200,
  /** Titles, folders and groups are cut at this many characters. */
  maxTextLength: 200,
  timeoutMs: 10_000,
  maxBytes: 8 * 1024 * 1024,
} as const;

/** The counters platform.metric_rate reads, each with the one label it is summed by. */
export const STAFF_ACCESS_METRIC_LABELS = {
  pii_redaction_model_fallbacks_total: "reason",
  pii_redaction_model_pressure_total: "kind",
  pii_evaluation_model_failures_total: "reason",
} as const;

export type StaffAccessMetricName = keyof typeof STAFF_ACCESS_METRIC_LABELS;

const metricNames = Object.keys(STAFF_ACCESS_METRIC_LABELS) as [
  StaffAccessMetricName,
  ...StaffAccessMetricName[],
];

const limits = STAFF_ACCESS_OBSERVABILITY_LIMITS;

const metricRateInput = z
  .object({
    metric: z.enum(metricNames),
    /** How far back from `until` the series reaches, in seconds; an hour when left out. */
    windowSeconds: z.number().int().min(limits.minWindowSeconds).max(limits.maxWindowSeconds),
    /** Seconds between points; five minutes when left out. */
    stepSeconds: z.number().int().min(limits.minStepSeconds).max(limits.maxStepSeconds),
    /** End of the window; now when left out. */
    until: isoTime,
    ...pageInput,
  })
  .partial({ windowSeconds: true, stepSeconds: true, until: true })
  .strict()
  .refine(
    (input) =>
      (input.windowSeconds ?? limits.defaultWindowSeconds) /
        (input.stepSeconds ?? limits.defaultStepSeconds) <=
      limits.maxPoints,
    { message: `a window holds at most ${limits.maxPoints} steps`, path: ["stepSeconds"] },
  );

export const STAFF_ACCESS_OBSERVABILITY_FUNCTIONS = {
  "platform.alert_rules": entry({
    title: "Grafana's alert rules: uid, title, folder, rule group, paused and last change",
    scope: "platform",
    answers:
      "Which alert rules Grafana holds and when each changed, to find rules no file in code " +
      "manages. No query, label, annotation or contact point is answered.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          uid: z.string(),
          title: z.string(),
          folder: z.string(),
          ruleGroup: z.string(),
          isPaused: z.boolean(),
          updatedAt: isoTime.nullable(),
        })
        .strict(),
    ),
  }),
  "platform.metric_rate": entry({
    title: "The per-second rate of an allowlisted Prometheus counter, summed by its one label",
    scope: "platform",
    answers:
      "How often the PII redaction model fell back, came under pressure or failed, by reason or " +
      "kind, over 5 minutes to 7 days. Platform-wide; no organization or project label.",
    input: metricRateInput,
    output: z
      .object({
        metric: z.enum(metricNames),
        label: z.enum(["reason", "kind"]),
        from: isoTime,
        until: isoTime,
        stepSeconds: z.number().int(),
        /** The range each point's `rate()` reads. */
        rateSeconds: z.number().int(),
        /** Series left out because they carried a label other than `label`. */
        withheldSeries: z.number().int(),
        series: staffAccessPageSchema(
          z
            .object({
              /** The series' value of `label`, or "other" when it is not a plain word. */
              labelValue: z.string(),
              times: z.array(isoTime),
              perSecond: z.array(z.number()),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
