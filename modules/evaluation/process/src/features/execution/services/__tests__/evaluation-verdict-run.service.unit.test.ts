/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type { RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const FAILS_ON_TRUE: EvaluatorEngine = {
  kind: "llm_judge",
  resultType: "pass_fail",
  failOn: ["true"],
};

/** The evaluator answered true, as langevals' llm_boolean reports it: passed. */
const ANSWERED_TRUE: SingleEvaluationResult = {
  status: "processed",
  passed: true,
  score: 1,
  details: "The output is rude.",
  cost: { amount: 0.001, currency: "USD" },
};

function runnerAnswering(result: SingleEvaluationResult) {
  const handed: unknown[] = [];
  const runner = EvaluationVerdictRunService.create({
    execution: {
      executeForData: async (input) => {
        handed.push(input);
        return result;
      },
    },
  });
  return { runner, handed };
}

const run: RunEvaluatorInput = {
  projectId: "project-1",
  evaluatorType: "langevals/llm_boolean",
  data: { type: "default", data: { output: "go away" } },
  settings: { prompt: "Return true when the output is rude" },
};

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given an evaluator whose failOn is true, called through the evaluate API", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("fails the run whose answer is true", async () => {
      const { runner, handed } = runnerAnswering(ANSWERED_TRUE);

      const result = await runner.runEvaluation({ ...run, verdictEngine: FAILS_ON_TRUE });

      expect(result).toMatchObject({ passed: false, score: 0, label: "true" });
      expect(handed[0]).not.toHaveProperty("verdictEngine");
    });

    it("keeps the result as it was when the call names no judge engine", async () => {
      const { runner } = runnerAnswering(ANSWERED_TRUE);

      expect(await runner.runEvaluation(run)).toEqual(ANSWERED_TRUE);
    });
  });

  describe("given a guardrail on that evaluator", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("blocks the call whose answer is true and records the cost as a block", async () => {
      const { runner } = runnerAnswering(ANSWERED_TRUE);
      const costs: Record<string, unknown>[] = [];
      const guardrails = EvaluationGuardrailCheckService.create({
        runner,
        ledger: {
          recordCost: async (input) => {
            costs.push(input.extraInfo ?? {});
            return { id: input.id };
          },
        },
      });

      const outcome = await guardrails.check({
        projectId: "project-1",
        evaluatorType: "langevals/llm_boolean",
        settings: run.settings,
        data: { input: "hi", output: "go away" },
        direction: "response",
        guardrail: { id: "guardrail-1", name: "Rude", monitorId: "monitor-1" },
        verdictEngine: FAILS_ON_TRUE,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(outcome).toMatchObject({ status: "evaluated", result: { passed: false } });
      expect(costs).toEqual([{ guardrail_id: "guardrail-1", decision: "block" }]);
    });
  });
});
