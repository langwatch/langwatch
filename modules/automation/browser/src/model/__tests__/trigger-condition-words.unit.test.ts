import type { TriggerMatchPlan } from "@langwatch/automation-contract";
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  buildRateRule,
  printDatasetStatement,
  printFailStatement,
  printRateStatement,
} from "../follow-up-statement.ts";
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
      query: printFailStatement({ monitorId: "monitor_1" }),
      monitorId: "monitor_1",
      matchPlan: planOf({ subject: "evaluations" }),
      notificationCadence: "15min_digest",
    });
    expect(describeTriggerCondition(trigger)).toBe("every fail, grouped every 15 min");
  });

  /** @scenario "A dataset follow-up action reads as every fail" */
  it("reads the block's dataset statement as every fail", () => {
    const trigger = triggerOf({
      query: printDatasetStatement({ monitorId: "monitor_1" }),
      monitorId: "monitor_1",
      matchPlan: planOf({
        subject: "evaluations",
        conditions: ["EvaluatorId = 'monitor_1'", "Passed = 0"].map((text) => ({
          kind: "comparison" as const,
          runsOn: "settled_trace" as const,
          filter: null,
          evaluationRow: null,
          text,
          added: false,
        })),
      }),
    });
    expect(describeTriggerCondition(trigger)).toBe("every fail");
    expect(describeTriggerCondition({ ...trigger, notificationCadence: "hourly_digest" })).toBe(
      "every fail, grouped every hour",
    );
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

  /** @scenario "A pass rate alert reads as the rate under its line over its window" */
  it("reads a pass rate alert over a window the picker does not offer", () => {
    const trigger = triggerOf({
      query: printRateStatement("monitor_1"),
      monitorId: "monitor_1",
      matchPlan: planOf({ subject: "evaluations", shape: "value" }),
      actionParams: { ...buildRateRule({ thresholdPercent: 90, windowMinutes: 5 }) },
    });
    expect(describeTriggerCondition(trigger)).toBe("pass rate under 90% over 5 min");
  });

  /** @scenario "A rows statement names the conditions its author wrote" */
  it("names the written conditions and leaves out the added guard", () => {
    const condition = { kind: "comparison", runsOn: "settled_trace", filter: null } as const;
    const trigger = triggerOf({
      query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5 AND has(Models, 'gpt-5')",
      matchPlan: planOf({
        conditions: [
          { ...condition, text: "TotalCost > 0.5", evaluationRow: null, added: false },
          { ...condition, text: "has(Models, 'gpt-5')", evaluationRow: null, added: false },
          { ...condition, text: "Origin = 'online'", evaluationRow: null, added: true },
        ],
      }),
      notificationCadence: "15min_digest",
    });
    expect(describeTriggerCondition(trigger)).toBe(
      "every matching trace where TotalCost > 0.5 and has(Models, 'gpt-5'), grouped every 15 min",
    );
  });

  it("counts the conditions past the first two", () => {
    const condition = { kind: "comparison", runsOn: "settled_trace", filter: null } as const;
    const texts = ["A = 1", "B = 2", "C = 3", "D = 4"];
    const trigger = triggerOf({
      query: "SELECT TraceId FROM traces WHERE A = 1 AND B = 2 AND C = 3 AND D = 4",
      matchPlan: planOf({
        conditions: texts.map((text) => ({
          ...condition,
          text,
          evaluationRow: null,
          added: false,
        })),
      }),
    });
    expect(describeTriggerCondition(trigger)).toBe(
      "every matching trace where A = 1 and B = 2 and 2 more",
    );
  });

  /** @scenario "The live application condition reads in the evaluation editor's words" */
  it("says the live application's traffic in words, apart from the other conditions", () => {
    const wordsOf = (...texts: string[]) =>
      describeTriggerCondition(
        triggerOf({
          query: `SELECT TraceId FROM traces WHERE ${texts.join(" AND ")}`,
          matchPlan: planOf({
            conditions: texts.map((text) => ({
              kind: "comparison",
              runsOn: "settled_trace",
              filter: null,
              text,
              evaluationRow: null,
              added: false,
            })),
          }),
        }),
      );
    const live = applicationTrafficConditionOf("trace");
    const words = "every matching trace from your live application, not tests or simulations";
    expect(wordsOf(live, "TotalCost > 0.5")).toBe(`${words}, where TotalCost > 0.5`);
    expect(wordsOf(live)).toBe(words);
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
    const followUp = triggerOf({
      monitorId: "monitor_1",
      query: printFailStatement({ monitorId: "monitor_1" }),
    });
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
