/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  DRAFT_MONITOR_ID,
  EvaluationVerdictRunService,
} from "../evaluation-verdict-run.service.ts";

const FAILS_ON_TRUE: EvaluatorEngine = {
  kind: "llm_judge",
  resultType: "pass_fail",
  failOn: ["true"],
};

const ANSWERED_TRUE: SingleEvaluationResult = {
  status: "processed",
  passed: true,
  score: 1,
  details: "The output is rude.",
  cost: { amount: 0.001, currency: "USD" },
};

describe("Feature: Test an unsaved online evaluation on the project's own traces", () => {
  describe("given a draft judge whose failOn is true, answering true on a trace", () => {
    /** @scenario "The draft judge runs with its failing answers, as an online run does" */
    it("hands the run the draft's engine as an online run's monitor and fails the answer", async () => {
      const handed: unknown[] = [];
      const runner = EvaluationVerdictRunService.create({
        execution: {
          executeForData: async (input) => {
            handed.push(input);
            return ANSWERED_TRUE;
          },
        },
      });

      const result = await runner.runDraft({
        projectId: "project-1",
        evaluatorType: "langevals/llm_boolean",
        data: { type: "default", data: { output: "go away" } },
        settings: { prompt: "Return true when the output is rude" },
        engine: FAILS_ON_TRUE,
      });

      expect(result).toMatchObject({ passed: false, score: 0, label: "true" });
      expect(handed[0]).toMatchObject({
        monitor: {
          id: DRAFT_MONITOR_ID,
          isGuardrail: false,
          isThreadLevel: false,
          engine: FAILS_ON_TRUE,
        },
      });
      expect(handed[0]).not.toHaveProperty("traceId");
    });
  });
});
