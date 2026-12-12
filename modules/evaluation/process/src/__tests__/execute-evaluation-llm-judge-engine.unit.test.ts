/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a monitor whose label points at an LLM judge version marking unsolved as failing", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The online run hands the execution the engine of the version it resolved */
      it("hands the execution that version's engine, failing answers included", async () => {
        const deps = buildExecutionDeps({
          monitor: buildMonitor({
            id: "monitor_j",
            projectId: "project_j",
            checkType: "langevals/llm_category",
            evaluatorLabel: "production",
            evaluator: {
              id: "evaluator_j",
              projectId: "project_j",
              version: 4,
              type: "evaluator",
              config: {
                evaluatorType: "langevals/llm_category",
                settings: { model: "openai/gpt-6-luna", prompt: "Solved?" },
              },
              engine: { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] },
            },
          }),
        });

        await EvaluationExecutionIntentService.create(deps).handle(
          buildExecuteCommand({
            tenantId: "project_j",
            evaluatorId: "monitor_j",
            evaluatorType: "langevals/llm_category",
            evaluationId: "eval_j",
            traceId: "trace_j",
          }),
        );

        const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0];
        expect(call?.engine).toEqual({
          kind: "llm_judge",
          resultType: "category",
          failOn: ["unsolved"],
        });
      });
    });
  });
});
