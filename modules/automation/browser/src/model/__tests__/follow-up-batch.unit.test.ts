/**
 * @see modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 * @see modules/automation/specs/automations-page.feature
 * The alert the follow-up block writes at batch level, and the words the Automations list reads.
 */
import type { BatchAlertMetric, TriggerMatchPlan } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { fitFollowUpLevel, parseFollowUpBlock } from "../follow-up-block.ts";
import {
  buildBatchRule,
  parseFollowUpWhen,
  printBatchStatement,
  printFollowUpStatement,
  printRateStatement,
  startingScoreLineOf,
} from "../follow-up-statement.ts";
import {
  classifyTriggerSubject,
  describeTriggerCondition,
  describeValueAlertRule,
  subjectKey,
  subjectLabel,
} from "../trigger-condition-words.ts";

const MONITOR = "monitor_1";

function storedBatch({ metric, threshold }: { metric: BatchAlertMetric; threshold: number }) {
  return {
    query: printBatchStatement({ monitorId: MONITOR, metric }),
    matchPlan: null,
    monitorId: MONITOR,
    customGraphId: null,
    actionParams: { members: ["ops@acme.com"], ...buildBatchRule({ metric, threshold }) },
    notificationCadence: "immediate",
  };
}

describe("the average score line an alert starts at", () => {
  /** @scenario "The average score line starts inside the judge's range" */
  it("is the middle of the judge's range, and 0.5 while no range is known", () => {
    expect(startingScoreLineOf({ min: 1, max: 5 })).toBe(3);
    expect(startingScoreLineOf({ min: 0, max: 1 })).toBe(0.5);
    expect(startingScoreLineOf({ min: 0, max: 0.33 })).toBe(0.17);
    expect(startingScoreLineOf({ min: 0.001, max: 0.003 })).toBe(0.002);
    expect(startingScoreLineOf({ min: 1.001, max: 1.004 })).toBe(1.0025);
    expect(startingScoreLineOf(undefined)).toBe(0.5);
    expect(startingScoreLineOf({ min: 5, max: 1 })).toBe(0.5);
  });
});

describe("a batch alert of the follow-up block", () => {
  /** @scenario "A batch alert writes its statement and a rule that fires once per window" */
  it("writes the evaluation's statement per metric and a rule checked once per window", () => {
    expect(
      printFollowUpStatement({
        monitorId: MONITOR,
        when: { kind: "batch", metric: "pass_rate", threshold: 90 },
      }),
    ).toBe(printRateStatement(MONITOR));
    expect(buildBatchRule({ metric: "pass_rate", threshold: 90 })).toEqual({
      operator: "lt",
      threshold: 0.9,
      minResults: 0,
      cooldownMinutes: 0,
      batch: { metric: "pass_rate" },
    });
    expect(printBatchStatement({ monitorId: MONITOR, metric: "average_score" })).toContain(
      "avg(Score) AS value, count() AS n",
    );
    expect(printBatchStatement({ monitorId: MONITOR, metric: "judged" })).toContain(
      "SELECT count() AS value FROM evaluations",
    );
    expect(buildBatchRule({ metric: "stopped", threshold: 0 })).toMatchObject({
      operator: "gte",
      threshold: 1,
    });

    const cases = [
      { metric: "pass_rate", threshold: 87.5 },
      { metric: "average_score", threshold: 0.5 },
      { metric: "judged", threshold: 100 },
      { metric: "stopped", threshold: 1 },
    ] as const;
    for (const { metric, threshold } of cases) {
      expect(
        parseFollowUpWhen({ trigger: storedBatch({ metric, threshold }), monitorId: MONITOR }),
      ).toEqual({ kind: "batch", metric, threshold });
    }
  });

  /** @scenario "A batch alert writes its statement and a rule that fires once per window" */
  it("fits a stored alert to the evaluation's level and back", () => {
    const state = parseFollowUpBlock({
      triggers: [
        {
          ...storedBatch({ metric: "judged", threshold: 50 }),
          id: "trigger-1",
          name: "Refunds: batch alert",
          action: "SEND_EMAIL",
          active: true,
        },
      ],
      monitorId: MONITOR,
      email: undefined,
    });
    expect(state.alert.when).toEqual({ kind: "batch", metric: "judged", threshold: 50 });
    expect(fitFollowUpLevel({ state, isBatch: true })).toBe(state);
    expect(fitFollowUpLevel({ state, isBatch: false }).alert.when.kind).toBe("every_fail");
    const onFail = fitFollowUpLevel({ state, isBatch: false });
    expect(fitFollowUpLevel({ state: onFail, isBatch: true }).alert.when).toEqual({
      kind: "batch",
      metric: "pass_rate",
      threshold: 90,
    });
  });
});

describe("a batch alert on the Automations list", () => {
  /** @scenario "A batch alert reads as its batch condition under the evaluation's batches" */
  it("reads its batch condition and names the evaluation's batches", () => {
    const words = (metric: BatchAlertMetric, threshold: number) =>
      describeTriggerCondition(storedBatch({ metric, threshold }));

    expect(words("pass_rate", 90)).toBe("a batch's pass rate under 90%");
    expect(words("average_score", 0.5)).toBe("a batch's average score under 0.5");
    expect(words("judged", 100)).toBe("a batch judges fewer than 100");
    expect(words("stopped", 1)).toBe("a batch stops early (capped, limited or failed)");
    expect(
      subjectLabel({
        subject: classifyTriggerSubject(storedBatch({ metric: "pass_rate", threshold: 90 })),
        monitorNames: new Map([[MONITOR, "Refund check"]]),
      }),
    ).toBe("Refund check batches");
    const batchSubject = classifyTriggerSubject(
      storedBatch({ metric: "pass_rate", threshold: 90 }),
    );
    expect(subjectKey(batchSubject)).toBe(`${MONITOR}:batches`);
    expect(subjectKey({ kind: "evaluation", monitorId: MONITOR })).toBe(MONITOR);
  });
});

describe("a batch alert in the view drawer", () => {
  it("reads as its batch condition, never as a value over a window", () => {
    const valuePlan: TriggerMatchPlan = {
      version: 1,
      subject: "evaluations",
      shape: "value",
      conditions: [],
      traceFilter: null,
      evaluationRow: [],
      needsClickHouse: true,
      usesPeriod: false,
      value: { groupBy: [], counts: false },
    };
    const stored = {
      ...storedBatch({ metric: "pass_rate", threshold: 90 }),
      actionParams: {
        ...buildBatchRule({ metric: "pass_rate", threshold: 90 }),
        timePeriod: 1440,
      },
      matchPlan: valuePlan,
    };

    expect(describeValueAlertRule(stored)).toBeUndefined();
    expect(describeTriggerCondition(stored)).toBe("a batch's pass rate under 90%");
  });
});
