/**
 * Specs: modules/automation/specs/trigger-dataset-rows.feature,
 * modules/automation/specs/trigger-add-label.feature
 */
import {
  automationApiSaveFollowUpActionsInputSchema,
  datasetActionParamsSchema,
  labelActionParamsSchema,
  type TriggerEvaluationRow,
  type TriggerMatchPlan,
} from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { settlementTrigger } from "../../__tests__/fixtures/settlement.fixtures.ts";
import { failingResultsPlan } from "../../__tests__/testing.ts";
import {
  assertLabelRemovalNamesEvaluation,
  deriveLabelRemovedOnPass,
} from "../trigger-label.rules.ts";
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

/** The label a score with no pass or fail takes off a trigger on these conditions. */
function scoreLabelOn(conditions: TriggerMatchPlan["evaluationRow"]) {
  const plan = failingResultsPlan("monitor_1");
  const trigger = settlementTrigger("ADD_LABEL", {
    actionParams: { label: "needs-review" },
    query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Score IS NOT NULL",
    matchPlan: {
      ...plan,
      evaluationRow: [
        { column: "EvaluatorId", operator: "equals", value: "monitor_1" },
        ...conditions,
      ],
    },
  });
  return (score: number | null) =>
    deriveLabelRemovedOnPass({ trigger, queryFlagOn: true, row: row({ passed: null, score }) });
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

  /** @scenario "A saved follow-up action keeps its sample rate" */
  it("keeps the sample rate on a saved follow-up dataset action", () => {
    const parsed = automationApiSaveFollowUpActionsInputSchema.parse({
      projectId: "project-1",
      monitorId: "monitor_1",
      actions: [
        {
          kind: "save",
          name: "Keep a tenth",
          action: "ADD_TO_DATASET",
          query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1'",
          actionParams: { datasetId: "dataset-1", sampleRate: 0.1 },
        },
      ],
    });

    const [action] = parsed.actions;
    expect(action?.kind === "save" && action.actionParams.sampleRate).toBe(0.1);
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

  /** @scenario "A score over the line takes off a label added under it" */
  it("names the label for a score over the trigger's line, never for one under it", () => {
    const removedOn = scoreLabelOn([{ column: "Score", operator: "less", value: 3 }]);

    expect(removedOn(4)).toBe("needs-review");
    expect(removedOn(2)).toBeUndefined();
    expect(removedOn(null)).toBeUndefined();
  });

  /** @scenario "Only a score that is not under the line counts as a pass" */
  it("keeps a label added over a line, whatever the later score", () => {
    const removedOn = scoreLabelOn([{ column: "Score", operator: "greater", value: 8 }]);

    expect(removedOn(2)).toBeUndefined();
    expect(removedOn(9)).toBeUndefined();
  });

  /** @scenario "Only a score that is not under the line counts as a pass" */
  it("keeps the label on a score under the line that misses another condition", () => {
    const removedOn = scoreLabelOn([
      { column: "Score", operator: "lessOrEquals", value: 3 },
      { column: "Label", operator: "equals", value: "unsafe" },
    ]);

    expect(removedOn(3)).toBeUndefined();
    expect(removedOn(4)).toBe("needs-review");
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

  /** @scenario "A trigger on passing results keeps the label it adds" */
  it("names none for a pass the trigger's own conditions match", () => {
    const failing = failingResultsPlan("monitor_1");
    const evaluationRow = [
      { column: "EvaluatorId" as const, operator: "equals" as const, value: "monitor_1" },
      { column: "Passed" as const, operator: "equals" as const, value: 1 },
    ];
    const trigger = settlementTrigger("ADD_LABEL", {
      actionParams: { label: "looks-good" },
      query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 1",
      matchPlan: {
        ...failing,
        conditions: failing.conditions.map((condition) => ({ ...condition, evaluationRow })),
        evaluationRow,
      },
    });

    expect(deriveLabelRemovedOnPass({ trigger, queryFlagOn: true, row: row({}) })).toBeUndefined();
  });
});

const typeOnlyPlan = {
  ...failingResultsPlan("monitor_1"),
  evaluationRow: [
    {
      column: "EvaluatorType" as const,
      operator: "equals" as const,
      value: "langevals/llm_boolean",
    },
    { column: "Passed" as const, operator: "equals" as const, value: 0 },
  ],
};

describe("a label removed on a pass names one evaluation", () => {
  /** @scenario "A pass of another evaluator of the same type leaves the label alone" */
  it("names none for a pass matched only by evaluator type", () => {
    const trigger = settlementTrigger("ADD_LABEL", {
      actionParams: { label: "needs-review" },
      query:
        "SELECT TraceId FROM evaluations WHERE EvaluatorType = 'langevals/llm_boolean' AND Passed = 0",
      matchPlan: typeOnlyPlan,
      monitorId: null,
    });

    const label = deriveLabelRemovedOnPass({
      trigger,
      queryFlagOn: true,
      row: row({ evaluatorId: "monitor_2" }),
    });

    expect(label).toBeUndefined();
  });

  /** @scenario "A label removed on a pass needs a query naming one evaluation" */
  it("refuses removal without an evaluator and accepts it turned off", () => {
    const save = (actionParams: Record<string, unknown>) => () =>
      assertLabelRemovalNamesEvaluation({
        action: "ADD_LABEL",
        actionParams,
        matchPlan: typeOnlyPlan,
        monitorId: null,
      });

    expect(save({ label: "needs-review" })).toThrow(
      expect.objectContaining({
        code: "automation_label_query_required",
        meta: expect.objectContaining({ reason: "no_evaluator" }),
      }),
    );
    expect(save({ label: "needs-review", removeOnPass: false })).not.toThrow();
  });

  /** @scenario "A label removed on a pass needs every condition on the result itself" */
  it("refuses removal when a condition cannot be read off the result", () => {
    const named = failingResultsPlan("monitor_1");
    const matchPlan = {
      ...named,
      conditions: [
        ...named.conditions,
        {
          text: "position(Reason, 'unsafe') > 0",
          kind: "custom",
          runsOn: "microbatch" as const,
          filter: null,
          evaluationRow: null,
          added: false,
        },
      ],
    };
    const save = (actionParams: Record<string, unknown>) => () =>
      assertLabelRemovalNamesEvaluation({
        action: "ADD_LABEL",
        actionParams,
        matchPlan,
        monitorId: null,
      });

    expect(save({ label: "needs-review" })).toThrow(
      expect.objectContaining({
        code: "automation_label_query_required",
        meta: expect.objectContaining({ reason: "unchecked_condition" }),
      }),
    );
    expect(save({ label: "needs-review", removeOnPass: false })).not.toThrow();
  });
});
