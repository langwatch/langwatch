/**
 * Specs: modules/automation/specs/trigger-dataset-rows.feature,
 * modules/automation/specs/trigger-add-label.feature
 */
import {
  datasetActionParamsSchema,
  labelActionParamsSchema,
  type TriggerEvaluationRow,
} from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { settlementTrigger } from "../../__tests__/fixtures/settlement.fixtures.ts";
import { failingResultsPlan } from "../../__tests__/testing.ts";
import { deriveLabelRemovedOnPass } from "../trigger-label.rules.ts";
import { isTraceSampledIn } from "../trigger-sample.rules.ts";

const sampled = settlementTrigger("ADD_TO_DATASET", {
  actionParams: { datasetId: "dataset-1", sampleRate: 0.25 },
});

function row(overrides: Partial<TriggerEvaluationRow>): TriggerEvaluationRow {
  return {
    evaluatorId: "monitor_1",
    evaluatorName: null,
    evaluatorType: "langevals/llm_boolean",
    evaluatorVersion: null,
    status: "processed",
    passed: true,
    score: null,
    label: null,
    reason: null,
    origin: "online",
    isGuardrail: false,
    costUsd: null,
    conversationId: null,
    ...overrides,
  };
}

function labelTrigger(actionParams: Record<string, unknown>) {
  return settlementTrigger("ADD_LABEL", {
    actionParams,
    query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
    matchPlan: failingResultsPlan("monitor_1"),
  });
}

describe("the trigger sample rate", () => {
  /** @scenario "A sampled-out trace records no match" */
  it("keeps a trace hashing under the rate and drops one over it, the same way every time", () => {
    // FNV-1a: "kept-trace" hashes to about 0.11, "trace-a" to about 0.78.
    const decisions = ["kept-trace", "trace-a", "kept-trace", "trace-a"].map((traceId) =>
      isTraceSampledIn({ trigger: sampled, traceId }),
    );

    expect(decisions).toEqual([true, false, true, false]);
  });

  it("keeps every match of a trigger with no sample rate", () => {
    const unsampled = settlementTrigger("ADD_TO_DATASET", { actionParams: { datasetId: "d" } });

    expect(isTraceSampledIn({ trigger: unsampled, traceId: "trace-a" })).toBe(true);
  });

  /** @scenario "A sample rate outside 0 to 1 is refused" */
  it.each([1.5, 0, -0.1])("refuses the sample rate %s", (sampleRate) => {
    const parsed = datasetActionParamsSchema.safeParse({ datasetId: "dataset-1", sampleRate });

    expect(parsed.success).toBe(false);
  });

  it("accepts a dataset action with no mapping", () => {
    const parsed = datasetActionParamsSchema.safeParse({ datasetId: "dataset-1", sampleRate: 0.1 });

    expect(parsed.success).toBe(true);
  });
});

describe("the label parameters", () => {
  /** @scenario "The label parameters are read and refused like any other action's" */
  it.each([[""], ["   "], ["x".repeat(201)]])("refuses the label %j", (label) => {
    expect(labelActionParamsSchema.validate({ label })).toBe(false);
  });

  it("takes the label off on a pass unless told not to", () => {
    expect(labelActionParamsSchema.parse({ label: "needs-review" }).removeOnPass).toBe(true);
  });
});

describe("deriveLabelRemovedOnPass", () => {
  /** @scenario "A passing result of the same evaluation removes the label from a labelled trace" */
  it("names the label for a passing result of the watched evaluation", () => {
    const label = deriveLabelRemovedOnPass({
      trigger: labelTrigger({ label: "needs-review" }),
      queryFlagOn: true,
      row: row({}),
    });

    expect(label).toBe("needs-review");
  });

  /** @scenario "A trigger with removal turned off keeps the label" */
  it("names none when removal is turned off", () => {
    const label = deriveLabelRemovedOnPass({
      trigger: labelTrigger({ label: "needs-review", removeOnPass: false }),
      queryFlagOn: true,
      row: row({}),
    });

    expect(label).toBeUndefined();
  });

  /** @scenario "A passing result of another evaluation leaves the label alone" */
  it("names none for another evaluation's pass or a failing result", () => {
    const trigger = labelTrigger({ label: "needs-review" });

    expect(
      deriveLabelRemovedOnPass({
        trigger,
        queryFlagOn: true,
        row: row({ evaluatorId: "monitor_2" }),
      }),
    ).toBeUndefined();
    expect(
      deriveLabelRemovedOnPass({ trigger, queryFlagOn: true, row: row({ passed: false }) }),
    ).toBeUndefined();
  });
});
