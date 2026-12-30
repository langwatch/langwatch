import { describe, expect, it } from "vitest";

import { batchTrigger } from "../../features/batch-alert/services/__tests__/batch-alert.fixture.ts";
import { readValueAlertRule, valueAlertActionParamsUpdate } from "../value-alert.rules.ts";

const BATCH_RULE = {
  operator: "lt" as const,
  threshold: 0.9,
  minResults: 0,
  cooldownMinutes: 0,
  batch: { metric: "pass_rate" as const },
};

const WINDOWED_RULE = {
  operator: "lt" as const,
  threshold: 0.9,
  minResults: 20,
  cooldownMinutes: 60,
  timePeriod: 60,
};

function read({
  stated,
  monitorId,
  customGraphId,
}: {
  stated: typeof BATCH_RULE | typeof WINDOWED_RULE;
  monitorId: string | null;
  customGraphId: string | null;
}) {
  return readValueAlertRule({
    isValue: true,
    action: "SEND_EMAIL",
    stated,
    stored: undefined,
    owner: { monitorId, customGraphId },
  });
}

function codeOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return { code: (error as { code?: string }).code, meta: (error as { meta?: unknown }).meta };
  }
  return undefined;
}

describe("readValueAlertRule", () => {
  describe("given a batch rule", () => {
    /** @scenario "A batch alert is refused without the online evaluation it follows" */
    it("is refused without a monitorId", () => {
      expect(
        codeOf(() => read({ stated: BATCH_RULE, monitorId: null, customGraphId: null })),
      ).toEqual({
        code: "trigger_value_alert_rule_invalid",
        meta: { field: "valueAlert", reason: "batch_without_evaluation" },
      });
    });

    /** @scenario "A batch alert is refused without the online evaluation it follows" */
    it("is refused on an automation that has a graph", () => {
      expect(
        codeOf(() =>
          read({ stated: BATCH_RULE, monitorId: "monitor_1", customGraphId: "graph_1" }),
        ),
      ).toEqual({
        code: "trigger_value_alert_rule_invalid",
        meta: { field: "valueAlert", reason: "batch_without_evaluation" },
      });
    });

    it("is read when it names its online evaluation", () => {
      expect(read({ stated: BATCH_RULE, monitorId: "monitor_1", customGraphId: null })).toEqual(
        BATCH_RULE,
      );
    });
  });

  describe("given a stored batch alert", () => {
    /** @scenario "A batch alert is refused without the online evaluation it follows" */
    it("refuses an update that unlinks its evaluation, judged on the monitor it will store", () => {
      const stored = batchTrigger();
      const update = (monitorId: string | null) => () =>
        valueAlertActionParamsUpdate({
          stored,
          plan: stored.matchPlan,
          matchPlan: undefined,
          monitorId,
          input: {},
          delivery: undefined,
        });

      expect(codeOf(update(null))).toEqual({
        code: "trigger_value_alert_rule_invalid",
        meta: { field: "valueAlert", reason: "batch_without_evaluation" },
      });
      expect(codeOf(update("monitor_2"))).toBeUndefined();
    });
  });

  describe("given a rule over a rolling window", () => {
    /** @scenario "A batch alert is refused without the online evaluation it follows" */
    it("saves without a monitorId", () => {
      expect(read({ stated: WINDOWED_RULE, monitorId: null, customGraphId: null })).toEqual(
        WINDOWED_RULE,
      );
    });
  });
});
