import type { TriggerMatchPlan } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { buildRateRule, printFailStatement, printRateStatement } from "../follow-up-statement.ts";
import {
  classifyTriggerSubject,
  describeTriggerCondition,
  subjectLabel,
  type TriggerWordsInput,
} from "../trigger-condition-words.ts";

function planOf(overrides: Partial<TriggerMatchPlan>): TriggerMatchPlan {
  return {
    version: 1,
    subject: "traces",
    shape: "rows",
    conditions: [],
    traceFilter: null,
    evaluationRow: [],
    needsClickHouse: false,
    usesPeriod: false,
    ...overrides,
  };
}

function triggerOf(overrides: Partial<TriggerWordsInput>): TriggerWordsInput {
  return {
    query: null,
    matchPlan: null,
    monitorId: null,
    customGraphId: null,
    actionParams: {},
    notificationCadence: "immediate",
    ...overrides,
  };
}

describe("describeTriggerCondition", () => {
  /** @scenario "A follow-up action on every fail reads as every fail, grouped by its cadence" */
  it("reads a fail statement with its digest", () => {
    const trigger = triggerOf({
      query: printFailStatement("monitor_1"),
      monitorId: "monitor_1",
      matchPlan: planOf({ subject: "evaluations" }),
      notificationCadence: "15min_digest",
    });
    expect(describeTriggerCondition(trigger)).toBe("every fail, grouped every 15 min");
  });

  /** @scenario "A pass rate alert reads as the rate under its line over its window" */
  it("reads the block's pass rate statement with its rule", () => {
    const trigger = triggerOf({
      query: printRateStatement("monitor_1"),
      monitorId: "monitor_1",
      matchPlan: planOf({ subject: "evaluations", shape: "value" }),
      actionParams: { ...buildRateRule({ thresholdPercent: 90, windowMinutes: 60 }) },
    });
    expect(describeTriggerCondition(trigger)).toBe("pass rate under 90% over 1 hour");
  });

  /** @scenario "A statement the words cannot say reads as a custom condition" */
  it("reads a grouped value statement as custom", () => {
    const trigger = triggerOf({
      query: "SELECT Model, count() AS value FROM traces GROUP BY Model",
      matchPlan: planOf({ shape: "value", value: { groupBy: ["Model"], counts: false } }),
      actionParams: { operator: "gt", threshold: 3, timePeriod: 60 },
    });
    expect(describeTriggerCondition(trigger)).toBe("custom query");
  });

  it("reads an ungrouped value statement with its rule", () => {
    const trigger = triggerOf({
      query: "SELECT count() AS value FROM traces WHERE x",
      matchPlan: planOf({ shape: "value", value: { groupBy: [], counts: false } }),
      actionParams: { operator: "gt", threshold: 3, timePeriod: 1440 },
    });
    expect(describeTriggerCondition(trigger)).toBe("value above 3 over 1 day");
  });

  it("reads a legacy filter automation as every matching trace", () => {
    expect(describeTriggerCondition(triggerOf({ notificationCadence: "hourly_digest" }))).toBe(
      "every matching trace, grouped every hour",
    );
  });
});

describe("classifyTriggerSubject", () => {
  /** @scenario "The subject chip names traces, the evaluation or custom" */
  it("names traces, the followed evaluation and custom", () => {
    const names = new Map([["monitor_1", "Refund check"]]);
    const traces = triggerOf({
      query: "SELECT TraceId FROM traces WHERE TotalCost > 1",
      matchPlan: planOf({}),
    });
    const followUp = triggerOf({ monitorId: "monitor_1", query: printFailStatement("monitor_1") });
    const custom = triggerOf({
      query: "SELECT TraceId FROM evaluations WHERE Passed = 0",
      matchPlan: planOf({ subject: "evaluations" }),
    });
    expect(
      [traces, followUp, custom].map((trigger) =>
        subjectLabel({ subject: classifyTriggerSubject(trigger), monitorNames: names }),
      ),
    ).toEqual(["Traces", "Refund check", "Custom"]);
  });
});
