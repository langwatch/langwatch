/** @see modules/staff-access/specs/staff-access-functions-observability.feature */
import { describe, expect, it } from "vitest";

import {
  alertRulesOfRuler,
  foldSeries,
  metricRateQuery,
  rateSecondsOf,
} from "../staff-access-observability.rules.ts";

const series = (labels: Record<string, string>, points: [number, number][]) => ({
  labels: new Map(Object.entries(labels)),
  points: points.map(([atSeconds, value]) => ({ atSeconds, value })),
});

describe("the observability rules", () => {
  /** @scenario "A rule title or folder longer than 200 characters is cut" */
  it("cuts a long title and folder at 200 characters", () => {
    const [rule] = alertRulesOfRuler({
      ["f".repeat(250)]: [
        { name: "group", rules: [{ grafana_alert: { uid: "u", title: "t".repeat(300) } }] },
      ],
    });

    expect(rule?.title).toHaveLength(200);
    expect(rule?.folder).toHaveLength(200);
    expect(rule?.isPaused).toBe(false);
    expect(rule?.updatedAt).toBeNull();
  });

  /** @scenario "Each allowlisted counter is summed by its own label" */
  it.each([
    ["pii_redaction_model_fallbacks_total", "reason"],
    ["pii_redaction_model_pressure_total", "kind"],
    ["pii_evaluation_model_failures_total", "reason"],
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
      label: "reason",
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
      label: "reason",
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
});
