/**
 * A refusal's code survives into the reported evaluation as its error text, or as its own cause
 * when the taxonomy names it (ADR-174 decision 7).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import {
  type EvaluationProcessingEvent,
  evaluatorFailureOf,
  INSTANT_EVAL_LIMIT_REACHED_CODE,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { executionResultOf } from "../rules/evaluation-execution-result.rules.ts";
import { instantEvalRefusalResultOf } from "../rules/instant-eval-judge-result.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
} from "./support/evaluation-execution.fixtures.ts";

function reportedError(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") {
    throw new Error("expected a reported evaluation event");
  }
  return event.data;
}

describe("Instant Evals refusal error code", () => {
  describe("given a judge result that is an error with a refusal code", () => {
    /** @scenario "The refusal's error code is kept in the reported result" */
    it.each([{ refusal: "project unknown", code: "instant_eval_project_unknown" }])(
      "reports error text naming $code ($refusal)",
      async ({ code }) => {
        const judged: SingleEvaluationResult = {
          status: "error",
          error_type: code,
          details: `Instant Evals could not judge this trace: ${code}`,
          traceback: [],
        };
        const deps = buildExecutionDeps({
          executionResult: executionResultOf({
            result: judged,
            evaluationThreadId: undefined,
            inputs: {},
          }),
        });

        const events = await EvaluationExecutionIntentService.create(deps).handle(
          buildExecuteCommand({ evaluatorType: "langevals/llm_boolean" }),
        );

        const reported = reportedError(events);
        expect(reported.status).toBe("error");
        expect(reported.error).toContain(code);
      },
    );

    /** @scenario "A judge refused at its monthly maximum is not told to upgrade" */
    it("stores a monthly maximum refusal under the limit reached code, in the judge's words", () => {
      const message = "used its maximum of $50 this month. It resets on the 1st of next month";

      expect(
        instantEvalRefusalResultOf({
          code: "instant_eval_free_budget_exhausted",
          message,
          monthlyMaximumUsd: 50,
        }),
      ).toMatchObject({
        status: "error",
        error_type: INSTANT_EVAL_LIMIT_REACHED_CODE,
        details: expect.stringContaining(message),
      });
    });

    /** @scenario "A free budget refusal is reported as its own cause with the way to upgrade" */
    it("reports a free budget refusal as the free evals used up cause", async () => {
      const code = "instant_eval_free_budget_exhausted";
      const judged: SingleEvaluationResult = {
        status: "error",
        error_type: code,
        details: `Instant Evals could not judge this trace: ${code}`,
        traceback: [],
      };
      const deps = buildExecutionDeps({
        executionResult: executionResultOf({
          result: judged,
          evaluationThreadId: undefined,
          inputs: {},
        }),
      });

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        buildExecuteCommand({ evaluatorType: "langevals/llm_boolean" }),
      );

      const reported = reportedError(events);
      expect(reported.status).toBe("error");
      expect(evaluatorFailureOf(reported.error).cause).toBe("evaluator_free_evals_used_up");
      expect(reported.error).toContain("Upgrade your plan");
    });
  });
});
