import { describe, expect, it } from "vitest";

import {
  buildRateRule,
  parseFollowUpWhen,
  printFailStatement,
  printFollowUpStatement,
  printRateStatement,
} from "../follow-up-statement.ts";

describe("follow-up statements", () => {
  /** @scenario "On fail writes a rows statement over the evaluation's results" */
  it("writes Passed = 0 over the evaluation's results", () => {
    expect(
      printFollowUpStatement({
        monitorId: "monitor_1",
        when: { kind: "every_fail", cadence: "15min_digest" },
      }),
    ).toBe("SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0");
  });

  /** @scenario "The rate control writes a value statement and its rule" */
  it("writes the pass rate as value, the count as n, over the dashboard period", () => {
    const statement = printFollowUpStatement({
      monitorId: "monitor_1",
      when: { kind: "rate", thresholdPercent: 90, windowMinutes: 60 },
    });
    expect(statement).toContain("countIf(Passed = 1) / count() AS value");
    expect(statement).toContain("count() AS n");
    expect(statement).toContain(
      "Passed IS NOT NULL AND ScheduledAt >= {dashboard_context_period_start:DateTime64}",
    );
    expect(buildRateRule({ thresholdPercent: 90, windowMinutes: 60 })).toMatchObject({
      operator: "lt",
      threshold: 0.9,
      timePeriod: 60,
    });
  });

  /** @scenario "A saved trigger the block printed reads back into its controls" */
  it("reads back both shapes into the same controls", () => {
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: {
          query: printFailStatement("monitor_1"),
          actionParams: {},
          notificationCadence: "hourly_digest",
        },
      }),
    ).toEqual({ kind: "every_fail", cadence: "hourly_digest" });
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: {
          query: printRateStatement("monitor_1"),
          actionParams: { ...buildRateRule({ thresholdPercent: 85, windowMinutes: 1440 }) },
          notificationCadence: "immediate",
        },
      }),
    ).toEqual({ kind: "rate", thresholdPercent: 85, windowMinutes: 1440 });
  });

  /** @scenario "A trigger edited into something else cannot be drawn" */
  it("refuses a statement that says more than the block writes", () => {
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: {
          query: `${printFailStatement("monitor_1")} AND TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 1)`,
          actionParams: {},
          notificationCadence: "immediate",
        },
      }),
    ).toBeUndefined();
  });

  it("escapes a quote in the monitor id", () => {
    expect(printFailStatement("a'b")).toContain("EvaluatorId = 'a''b'");
  });

  /** @scenario "A rate finer than the control stays undrawn" */
  it("refuses a threshold the percent control would round", () => {
    const trigger = {
      query: printRateStatement("monitor_1"),
      actionParams: {
        ...buildRateRule({ thresholdPercent: 90, windowMinutes: 60 }),
        threshold: 0.90004,
      },
      notificationCadence: "immediate",
    };
    expect(parseFollowUpWhen({ monitorId: "monitor_1", trigger })).toBeUndefined();
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: { ...trigger, actionParams: { ...trigger.actionParams, threshold: 0.995 } },
      }),
    ).toEqual({ kind: "rate", thresholdPercent: 99.5, windowMinutes: 60 });
  });
});
