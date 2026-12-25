/**
 * @vitest-environment node
 * A monitor whose judge is refused stores an error naming the refusal's cause, never a skip,
 * so its alerts fire (ADR-174 decision 7).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { evaluatorFailureOf } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationPlanReader } from "../features/execution/services/evaluation-judge-refusal.service.ts";
import { buildExecuteCommand } from "./support/evaluation-execution.fixtures.ts";
import { buildInstantEvalMonitor, reportedOf } from "./support/instant-eval-monitor.fixtures.ts";

describe("Instant Evals judge refused on a monitor", () => {
  describe("given a monitor whose judge is on Instant Evals and a spent free budget", () => {
    describe("when the monitor evaluates a trace", () => {
      /** @scenario "A refused monitor evaluation is stored as an error naming its cause" */
      it("stores an error filed under the free evals used up cause", async () => {
        const { handler, costRecorder } = buildInstantEvalMonitor({
          judge: async () => ({
            outcome: "refused",
            code: "instant_eval_free_budget_exhausted",
            message: "This organization has used its free Instant Evals budget.",
          }),
        });

        const events = await handler.handle(
          buildExecuteCommand({ evaluatorType: "langevals/llm_boolean" }),
        );

        const reported = reportedOf(events);
        expect(reported.status).toBe("error");
        expect(evaluatorFailureOf(reported.error).cause).toBe("evaluator_free_evals_used_up");
        expect(costRecorder.created).not.toHaveBeenCalled();
      });
    });
  });

  describe("given the judge refuses for the Instant Evals limit", () => {
    const refusedJudge = async () => ({
      outcome: "refused" as const,
      code: "instant_eval_free_budget_exhausted" as const,
      message:
        "This organization has used its $1 of free Instant Evals. To keep judging, pick another model for this judge or contact us to turn on usage billing.",
    });
    const planOf = (free: boolean): EvaluationPlanReader => ({
      getActivePlan: async () => ({ free }),
    });
    const errorOf = async (plans: EvaluationPlanReader) => {
      const { handler } = buildInstantEvalMonitor({ judge: refusedJudge, plans });
      const events = await handler.handle(
        buildExecuteCommand({ evaluatorType: "langevals/llm_boolean" }),
      );
      const reported = reportedOf(events);
      expect(reported.status).toBe("error");
      return reported.error ?? "";
    };

    describe("when the organization is on a paid plan", () => {
      /** @scenario "A paying organization's refused judge call is stored without an upgrade" */
      it("stores the limit reached cause, naming another model or LangWatch and no upgrade", async () => {
        const error = await errorOf(planOf(false));

        expect(evaluatorFailureOf(error).cause).toBe("evaluator_instant_evals_limit_reached");
        expect(error).toMatch(/another model/i);
        expect(error).toMatch(/contact LangWatch/i);
        expect(error).not.toMatch(/upgrade|free/i);
      });
    });

    describe("when the organization is on a free plan", () => {
      /** @scenario "A free organization's refused judge call keeps the free evals words" */
      it("keeps the free evals used up cause and its upgrade words", async () => {
        const error = await errorOf(planOf(true));

        expect(evaluatorFailureOf(error).cause).toBe("evaluator_free_evals_used_up");
        expect(error).toContain("Your free Instant Evals budget is used up.");
      });
    });

    describe("when the organization's plan cannot be read", () => {
      /** @scenario "A refused judge call whose plan cannot be read is never told to upgrade" */
      it("stores the limit reached cause, never an upgrade", async () => {
        const error = await errorOf({
          getActivePlan: async () => {
            throw new Error("the plan store is down");
          },
        });

        expect(evaluatorFailureOf(error).cause).toBe("evaluator_instant_evals_limit_reached");
        expect(error).not.toMatch(/upgrade/i);
      });
    });
  });
});
