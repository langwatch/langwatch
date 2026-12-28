/** @see modules/staff-access/specs/staff-access-functions-observability.feature */
import {
  STAFF_ACCESS_METRIC_LABEL,
  type StaffAccessMetricLabel,
  type StaffAccessMetricNameOf,
} from "@langwatch/staff-access-contract";
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  foldSeries,
  histogramQueries,
  histogramRows,
  metricRateQuery,
  rateSecondsOf,
} from "../staff-access-observability.rules.ts";

const series = (labels: Record<string, string>, points: [number, number][]) => ({
  labels: new Map(Object.entries(labels)),
  points: points.map(([atSeconds, value]) => ({ atSeconds, value })),
});

describe("the observability rules", () => {
  /** @scenario "Each allowlisted counter is summed by its own labels" */
  it.each([
    ["pii_redaction_model_fallbacks_total", "reason"],
    ["pii_redaction_model_pressure_total", "kind"],
    ["pii_evaluation_model_failures_total", "reason"],
    ["pii_presidio_calls_total", "level"],
    ["langevals_requests_total", "kind, evaluator"],
    ["es_handoff_total", "pipeline_name, lane_name, reason, outcome"],
    ["es_projection_rebuild_total", "projection_name, reason"],
    ["es_fold_refold_on_miss_total", "projection_name, outcome"],
  ] as const)("sums %s by %s", (metric, label) => {
    expect(metricRateQuery({ metric, rateSeconds: 300 })).toBe(
      `sum by (${label}) (rate(${metric}[5m]))`,
    );
  });

  it("reads rate() over the step, never under five minutes", () => {
    expect(rateSecondsOf(60)).toBe(300);
    expect(rateSecondsOf(3600)).toBe(3600);
  });

  /** @scenario "A series answered with any other label is left out" */
  it("withholds a series that carries another label", () => {
    const folded = foldSeries({
      labels: ["reason"],
      series: [
        series({ reason: "timeout" }, [[1, 0.5]]),
        series({ reason: "timeout", organization_id: "org_acme" }, [[1, 9]]),
      ],
    });

    expect(folded.withheld).toBe(1);
    expect(folded.rows).toEqual([{ labelValue: "timeout", points: new Map([[1, 0.5]]) }]);
  });

  /** @scenario "A label value that is not a plain word reads as other" */
  it("reads a value with a space or an id as other, summed", () => {
    const folded = foldSeries({
      labels: ["reason"],
      series: [
        series({ reason: "has a space" }, [[1, 1]]),
        series({ reason: "Org_ACME_1" }, [
          [1, 2],
          [2, 3],
        ]),
        series({}, [[1, 4]]),
      ],
    });

    expect(folded.rows).toEqual([
      {
        labelValue: "other",
        points: new Map([
          [1, 3],
          [2, 3],
        ]),
      },
      { labelValue: "unset", points: new Map([[1, 4]]) },
    ]);
  });

  /** @scenario "A label that holds code names keeps them, and nothing shaped like an id" */
  it("keeps a lane's code name, and reads an id or another label's camel case as other", () => {
    const folded = foldSeries({
      labels: ["lane_name", "reason"],
      codeNames: ["lane_name"],
      series: [
        series({ lane_name: "traceSummary", reason: "backlog_full" }, [[1, 1]]),
        series({ lane_name: "pm:automations", reason: "error" }, [[1, 2]]),
        series({ lane_name: "pm:simulation_run_execution", reason: "error" }, [[1, 2]]),
        series({ lane_name: "pm:project_1a2b", reason: "error" }, [[1, 2]]),
        series({ lane_name: "project_1A2b", reason: "backlogFull" }, [[1, 3]]),
        series({ reason: "error" }, [[1, 4]]),
      ],
    });

    expect(folded.rows.map((row) => row.labelValue)).toEqual([
      "traceSummary/backlog_full",
      "pm:automations/error",
      "pm:simulation_run_execution/error",
      "other/error",
      "other/other",
      "unset/error",
    ]);
  });

  /** @scenario "Each allowlisted histogram is asked for its count, median, p99 and longest bucket" */
  it("writes the slot wait's four queries, grouped by context and outcome", () => {
    const bucketRate =
      "sum by (le, context, outcome) " +
      "(rate(pii_redaction_model_slot_wait_milliseconds_bucket[5m]))";

    const queries = histogramQueries({
      metric: "pii_redaction_model_slot_wait_milliseconds",
      rateSeconds: 300,
    });

    expect(queries).toEqual({
      count:
        "sum by (context, outcome) " +
        "(increase(pii_redaction_model_slot_wait_milliseconds_count[5m]))",
      p50Ms: `histogram_quantile(0.5, ${bucketRate})`,
      p99Ms: `histogram_quantile(0.99, ${bucketRate})`,
      maxBucketMs: `histogram_quantile(1, ${bucketRate})`,
    });
  });

  /** @scenario "Each allowlisted histogram is asked for its count, median, p99 and longest bucket" */
  it("keeps the check duration to the PII evaluator types", () => {
    const only = '{evaluator_type=~"pii_redaction_model|presidio/pii_detection"}';

    const queries = histogramQueries({
      metric: "evaluation_duration_milliseconds",
      rateSeconds: 3600,
    });

    expect(queries.count).toBe(
      `sum by (evaluator_type) (increase(evaluation_duration_milliseconds_count${only}[60m]))`,
    );
    expect(queries.p50Ms).toBe(
      "histogram_quantile(0.5, sum by (le, evaluator_type) " +
        `(rate(evaluation_duration_milliseconds_bucket${only}[60m])))`,
    );
  });

  it("types each metric's joined label as a literal and reads it at run time", () => {
    expectTypeOf<
      StaffAccessMetricLabel<"pii_redaction_model_slot_wait_milliseconds">
    >().toEqualTypeOf<"context/outcome">();
    expectTypeOf<StaffAccessMetricNameOf<"counter">>().toEqualTypeOf<
      | "pii_redaction_model_fallbacks_total"
      | "pii_redaction_model_pressure_total"
      | "pii_evaluation_model_failures_total"
      | "pii_presidio_calls_total"
      | "langevals_requests_total"
      | "es_handoff_total"
      | "es_projection_rebuild_total"
      | "es_fold_refold_on_miss_total"
    >();

    expect(STAFF_ACCESS_METRIC_LABEL).toEqual({
      pii_redaction_model_fallbacks_total: "reason",
      pii_redaction_model_pressure_total: "kind",
      pii_evaluation_model_failures_total: "reason",
      pii_presidio_calls_total: "level",
      langevals_requests_total: "kind/evaluator",
      es_handoff_total: "pipeline_name/lane_name/reason/outcome",
      es_projection_rebuild_total: "projection_name/reason",
      es_fold_refold_on_miss_total: "projection_name/outcome",
      pii_redaction_model_slot_wait_milliseconds: "context/outcome",
      evaluation_duration_milliseconds: "evaluator_type",
    });
  });

  /** @scenario "A histogram's label values are joined, and a known evaluator type is kept" */
  it("joins label values by a slash and keeps a known value verbatim", () => {
    const folded = foldSeries({
      labels: ["context", "outcome"],
      combine: "max",
      series: [
        series({ context: "split", outcome: "granted" }, [[1, 40]]),
        series({ context: "split", outcome: "Bad Value" }, [[1, 7]]),
        series({ context: "split", outcome: "Other Bad" }, [[1, 9]]),
      ],
    });
    const known = foldSeries({
      labels: ["evaluator_type"],
      known: ["presidio/pii_detection"],
      series: [series({ evaluator_type: "presidio/pii_detection" }, [[1, 2]])],
    });

    expect(folded.rows).toEqual([
      { labelValue: "split/granted", points: new Map([[1, 40]]) },
      { labelValue: "split/other", points: new Map([[1, 9]]) },
    ]);
    expect(known.rows).toEqual([
      { labelValue: "presidio/pii_detection", points: new Map([[1, 2]]) },
    ]);
  });

  /** @scenario "A histogram's figures line up by time, null where a step saw nothing" */
  it("lines the figures up by time", () => {
    const row = (points: [number, number][]) => [
      { labelValue: "check/granted", points: new Map(points) },
    ];

    const rows = histogramRows({
      count: row([
        [1, 3],
        [2, 0],
      ]),
      p50Ms: row([[1, 5]]),
      p99Ms: row([[1, 9.9]]),
      maxBucketMs: row([[1, 10]]),
    });

    expect(rows).toEqual([
      {
        labelValue: "check/granted",
        times: [1, 2],
        count: [3, 0],
        p50Ms: [5, null],
        p99Ms: [9.9, null],
        maxBucketMs: [10, null],
      },
    ]);
  });
});
