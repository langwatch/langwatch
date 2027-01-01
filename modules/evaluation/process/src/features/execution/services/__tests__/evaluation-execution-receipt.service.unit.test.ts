/** @see specs/experiments/comparison.feature */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationCostService } from "../evaluation-cost.service.ts";
import { EvaluationExecutionReceiptService } from "../evaluation-execution-receipt.service.ts";

type Recorded = Parameters<EvaluationCostService["recordCost"]>[0];

function setup(
  answers: (() => { status: "processed"; cost: { currency: string; amount: number } })[],
) {
  const recorded: Recorded[] = [];
  const receipts = EvaluationExecutionReceiptService.create({
    execution: { execute: async () => answers.shift()!() },
    costs: {
      recordCost: async (cost) => {
        recorded.push(cost);
        return `evaluation-cost:${cost.idempotencyKey}`;
      },
    },
  });
  const execute = (attempt: number) =>
    receipts.execute({
      tenantId: "project-1",
      evaluationId: "evaluation-1",
      operationKey: "project-1:evaluation-1:execution",
      attempt,
      command: {
        projectId: "project-1",
        traceId: "trace-1",
        evaluatorType: "langevals/select_best_compare",
        settings: null,
        mappings: null,
      },
      cost: {
        isGuardrail: false,
        evaluatorName: "Comparison",
        evaluatorId: "evaluator-1",
        traceId: "trace-1",
        capDay: "2026-12-28",
      },
    });
  return { execute, recorded };
}

const failing = (spentUsd: number | undefined) => () => {
  const error = new EvaluatorExecutionError("The judge model could not be reached", {
    retryable: true,
  });
  error.spentUsd = spentUsd;
  throw error;
};

describe("the cost row of a run that is tried again", () => {
  /** @scenario "The check that answered is paid for when the other is tried again" */
  it("records what each attempt paid under a key of its own", async () => {
    const answered = { status: "processed" as const, cost: { currency: "USD", amount: 0.004 } };
    const { execute, recorded } = setup([failing(0.002), failing(0.002), () => answered]);

    await expect(execute(1)).rejects.toBeInstanceOf(EvaluatorExecutionError);
    await expect(execute(2)).rejects.toBeInstanceOf(EvaluatorExecutionError);
    await execute(3);

    expect(recorded.map(({ amount }) => amount)).toEqual([0.002, 0.002, 0.004]);
    expect(new Set(recorded.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(3);
    expect(recorded.map(({ capDay }) => capDay)).toEqual(Array(3).fill("2026-12-28"));
  });

  /** @scenario "The check that answered is paid for when the other is tried again" */
  it("records nothing for a failure that paid nothing", async () => {
    const { execute, recorded } = setup([failing(undefined)]);

    await expect(execute(1)).rejects.toBeInstanceOf(EvaluatorExecutionError);

    expect(recorded).toEqual([]);
  });
});
