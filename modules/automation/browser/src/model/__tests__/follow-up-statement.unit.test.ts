import { describe, expect, it } from "vitest";

import {
  buildRateRule,
  buildScoreRule,
  isDrawableWhen,
  parseFail,
  parseFollowUpWhen,
  printDatasetStatement,
  printFailStatement,
  printFollowUpStatement,
  printRateStatement,
  printScoreStatement,
} from "../follow-up-statement.ts";
import { describeTriggerCondition, followUpWhenWords } from "../trigger-condition-words.ts";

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

  /** @scenario "On fail reads the score of an evaluation that answers with one" */
  it.each([[3], [0.5], [-1], [1e-7]])("writes and reads back a fail under %d", (failLine) => {
    const query = printFailStatement({ monitorId: "monitor_1", failLine });
    expect(query).toBe(
      `SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Score < ${failLine}`,
    );
    const trigger = { query, actionParams: {}, notificationCadence: "hourly_digest" };
    const when = parseFollowUpWhen({ monitorId: "monitor_1", trigger });
    expect(when).toEqual({ kind: "every_fail", cadence: "hourly_digest", failLine });
    expect(when && followUpWhenWords(when)).toBe(
      `every score under ${failLine}, grouped every hour`,
    );
  });

  /** @scenario "On fail reads the score of an evaluation that answers with one" */
  it.each([[3], [1e-7]])(
    "writes and reads back a dataset action on a score under %d",
    (failLine) => {
      const query = printDatasetStatement({ monitorId: "monitor_1", failLine });
      expect(query).toBe(
        `SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Score < ${failLine}`,
      );
      const print = printDatasetStatement;
      expect(parseFail({ query, monitorId: "monitor_1", print })).toEqual({ failLine });
      expect(
        describeTriggerCondition({
          query,
          monitorId: "monitor_1",
          customGraphId: null,
          actionParams: { datasetId: "ds-1" },
          notificationCadence: "immediate",
        }),
      ).toBe(`every score under ${failLine}`);
    },
  );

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
          query: printFailStatement({ monitorId: "monitor_1" }),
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

  /** @scenario "The average score control writes a value statement and its rule" */
  it("writes the average score as value, the count as n, under the line over the window", () => {
    const when = { kind: "score", threshold: 0.7, windowMinutes: 1440 } as const;
    const statement = printFollowUpStatement({ monitorId: "monitor_1", when });
    expect(statement).toContain("avg(Score) AS value, count() AS n");
    expect(statement).toContain(
      "Score IS NOT NULL AND ScheduledAt >= {dashboard_context_period_start:DateTime64}",
    );
    expect(buildScoreRule(when)).toEqual({
      operator: "lt",
      threshold: 0.7,
      timePeriod: 1440,
      minResults: 20,
      cooldownMinutes: 60,
    });
    expect(followUpWhenWords(when)).toBe("average score under 0.7 over 1 day");
  });

  /** @scenario "A saved average score alert reads back into its controls" */
  it("reads a saved average score alert back into the average score control", () => {
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: {
          query: printScoreStatement("monitor_1"),
          actionParams: { ...buildScoreRule({ threshold: 0.7, windowMinutes: 1440 }) },
          notificationCadence: "immediate",
        },
      }),
    ).toEqual({ kind: "score", threshold: 0.7, windowMinutes: 1440 });
  });

  /** @scenario "A trigger edited into something else cannot be drawn" */
  it("leaves an alert over a window the picker does not offer undrawn", () => {
    const when = parseFollowUpWhen({
      monitorId: "monitor_1",
      trigger: {
        query: printScoreStatement("monitor_1"),
        actionParams: { ...buildScoreRule({ threshold: 0.7, windowMinutes: 5 }) },
        notificationCadence: "immediate",
      },
    });

    expect(when).toEqual({ kind: "score", threshold: 0.7, windowMinutes: 5 });
    expect(when && isDrawableWhen(when)).toBe(false);
    expect(isDrawableWhen({ kind: "score", threshold: 0.7, windowMinutes: 1440 })).toBe(true);
  });

  /** @scenario "A trigger edited into something else cannot be drawn" */
  it("refuses a statement that says more than the block writes", () => {
    expect(
      parseFollowUpWhen({
        monitorId: "monitor_1",
        trigger: {
          query: `${printFailStatement({ monitorId: "monitor_1" })} AND TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 1)`,
          actionParams: {},
          notificationCadence: "immediate",
        },
      }),
    ).toBeUndefined();
  });

  it("escapes a quote in the monitor id", () => {
    expect(printFailStatement({ monitorId: "a'b" })).toContain("EvaluatorId = 'a''b'");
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
