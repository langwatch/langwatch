/**
 * The observability ops function (ADR-202, amendments 2026-12-04, -09, -24 and -27): an allowlisted
 * Prometheus counter's rate, or an allowlisted histogram's figures, by its fixed labels.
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
  timeoutMs: 10_000,
  maxBytes: 8 * 1024 * 1024,
} as const;

/**
 * One series platform.metric_rate reads; `only` keeps a histogram to these label values.
 * `codeNames` are labels holding names registered in code, such as a projection's.
 */
export type StaffAccessMetric = Readonly<{
  kind: "counter" | "histogram";
  labels: readonly [string, ...string[]];
  only?: Readonly<{ label: string; values: readonly [string, ...string[]] }>;
  codeNames?: readonly string[];
}>;

/** A counter is summed, and a histogram grouped, by its labels; an answer joins them by "/". */
export const STAFF_ACCESS_METRICS = {
  pii_redaction_model_fallbacks_total: { kind: "counter", labels: ["reason"] },
  pii_redaction_model_pressure_total: { kind: "counter", labels: ["kind"] },
  pii_evaluation_model_failures_total: { kind: "counter", labels: ["reason"] },
  pii_presidio_calls_total: { kind: "counter", labels: ["level"] },
  langevals_requests_total: { kind: "counter", labels: ["kind", "evaluator"] },
  es_handoff_total: {
    kind: "counter",
    labels: ["pipeline_name", "lane_name", "reason", "outcome"],
    codeNames: ["pipeline_name", "lane_name"],
  },
  es_projection_rebuild_total: {
    kind: "counter",
    labels: ["projection_name", "reason"],
    codeNames: ["projection_name"],
  },
  es_fold_refold_on_miss_total: {
    kind: "counter",
    labels: ["projection_name", "outcome"],
    codeNames: ["projection_name"],
  },
  pii_redaction_model_slot_wait_milliseconds: {
    kind: "histogram",
    labels: ["context", "outcome"],
  },
  evaluation_duration_milliseconds: {
    kind: "histogram",
    labels: ["evaluator_type"],
    only: { label: "evaluator_type", values: ["pii_redaction_model", "presidio/pii_detection"] },
  },
} as const satisfies Record<string, StaffAccessMetric>;

export type StaffAccessMetricName = keyof typeof STAFF_ACCESS_METRICS;

const metricNames = Object.keys(STAFF_ACCESS_METRICS) as [
  StaffAccessMetricName,
  ...StaffAccessMetricName[],
];

type Metrics = typeof STAFF_ACCESS_METRICS;
type Kind = StaffAccessMetric["kind"];
type JoinedLabels<Labels extends readonly string[]> = Labels extends readonly [
  infer First extends string,
  ...infer Rest extends readonly string[],
]
  ? Rest extends readonly []
    ? First
    : `${First}/${JoinedLabels<Rest>}`
  : never;

/** The allowlisted names of one kind. */
export type StaffAccessMetricNameOf<K extends Kind> = {
  [Name in StaffAccessMetricName]: Metrics[Name]["kind"] extends K ? Name : never;
}[StaffAccessMetricName];

/** A metric's labels joined by "/", as an answer's `label` names them. */
export type StaffAccessMetricLabel<Name extends StaffAccessMetricName> = JoinedLabels<
  Metrics[Name]["labels"]
>;

/** Every allowlisted metric's labels joined by "/". */
export const STAFF_ACCESS_METRIC_LABEL = Object.fromEntries(
  metricNames.map((name) => [name, STAFF_ACCESS_METRICS[name].labels.join("/")]),
) as { readonly [Name in StaffAccessMetricName]: StaffAccessMetricLabel<Name> };

/** Narrows an allowlisted name to a counter, so its answer is typed as one. */
export function isStaffAccessCounter(
  name: StaffAccessMetricName,
): name is StaffAccessMetricNameOf<"counter"> {
  return STAFF_ACCESS_METRICS[name].kind === "counter";
}

/** The names and joined labels of one kind, as non-empty lists for an output enum. */
function allowlistOf<K extends Kind>(kind: K) {
  const names = metricNames.filter((name) => STAFF_ACCESS_METRICS[name].kind === kind);
  const labels = [...new Set(names.map((name) => STAFF_ACCESS_METRIC_LABEL[name]))];
  return {
    names: names as [StaffAccessMetricNameOf<K>, ...StaffAccessMetricNameOf<K>[]],
    labels: labels as [
      StaffAccessMetricLabel<StaffAccessMetricNameOf<K>>,
      ...StaffAccessMetricLabel<StaffAccessMetricNameOf<K>>[],
    ],
  };
}

const counters = allowlistOf("counter");
const histograms = allowlistOf("histogram");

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
    /** Prometheus answers both ends of the range, so a window of n steps holds n + 1 points. */
    (input) =>
      Math.floor(
        (input.windowSeconds ?? limits.defaultWindowSeconds) /
          (input.stepSeconds ?? limits.defaultStepSeconds),
      ) +
        1 <=
      limits.maxPoints,
    { message: `a window holds at most ${limits.maxPoints} points`, path: ["stepSeconds"] },
  );

const rangeFields = {
  from: isoTime,
  until: isoTime,
  stepSeconds: z.number().int(),
  /** The range each point's `rate()` reads. */
  rateSeconds: z.number().int(),
  /** Series left out because they carried a label other than the metric's own. */
  withheldSeries: z.number().int(),
};

const counterOutput = z
  .object({
    kind: z.literal("counter"),
    metric: z.enum(counters.names),
    label: z.enum(counters.labels),
    ...rangeFields,
    series: staffAccessPageSchema(
      z
        .object({
          /** The label values joined by "/", each "other" when it is not a plain word or name. */
          labelValue: z.string(),
          times: z.array(isoTime),
          perSecond: z.array(z.number()),
        })
        .strict(),
    ),
  })
  .strict();

/** One figure per entry of `times`; null where that step saw no observation. */
const perStep = z.array(z.number().nullable());

const histogramOutput = z
  .object({
    kind: z.literal("histogram"),
    metric: z.enum(histograms.names),
    /** The labels each series is grouped by, joined by "/". */
    label: z.enum(histograms.labels),
    ...rangeFields,
    series: staffAccessPageSchema(
      z
        .object({
          /** The label values joined by "/", each "other" when it is not a plain word. */
          labelValue: z.string(),
          times: z.array(isoTime),
          /** Observations in the `rateSeconds` before each time; `increase()`, so estimated. */
          count: perStep,
          /** Typical: the median, interpolated within its bucket. */
          p50Ms: perStep,
          /** The 99th percentile, interpolated within its bucket. */
          p99Ms: perStep,
          /**
           * Longest: the upper bound of the bucket the slowest observation fell in, so it took at
           * most this. Equal to the top bucket bound, it took that long or longer.
           */
          maxBucketMs: perStep,
        })
        .strict(),
    ),
  })
  .strict();

export const STAFF_ACCESS_OBSERVABILITY_FUNCTIONS = {
  "platform.metric_rate": entry({
    title:
      "An allowlisted Prometheus counter's per-second rate, or an allowlisted histogram's " +
      "count, median, p99 and longest bucket, by its fixed labels",
    scope: "platform",
    answers:
      "How often the PII redaction model fell back, came under pressure or failed, by reason or " +
      "kind; how long PII model calls waited for a slot, by context and outcome; how long a PII " +
      "check took, by evaluator type; how many hand-offs a queue refused, by pipeline, " +
      "lane, reason and outcome (recorded: kept for re-drive; unrecorded: not kept; redriven: a " +
      "kept one handled, or skipped as its lane is now off); how many rebuilds of an aggregate " +
      "from its event history started, by projection and reason (one for all the missed events a " +
      "rebuild covers; a retry counts again, and a start does not mean it finished); whether " +
      "anything still calls langevals, by kind of request and evaluator, and how many batches " +
      "Presidio analysed, by PII level; over 5 minutes to 7 days. Platform-wide; no organization " +
      "or project label.",
    input: metricRateInput,
    output: z.discriminatedUnion("kind", [counterOutput, histogramOutput]),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
