/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import type { CodeEvaluatorExecutionInput, EvaluatorApi } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { WorkflowEvaluationService } from "../../../evaluators/services/workflow-evaluation.service.ts";
import { EvaluationCustomEvaluationService } from "../evaluation-custom-evaluation.service.ts";

function serviceRecordingCode() {
  const asked: CodeEvaluatorExecutionInput[] = [];
  const service = EvaluationCustomEvaluationService.create({
    evaluators: createApiFixture<EvaluatorApi>({
      executeCode: async (input) => {
        asked.push(input);
        return { status: "processed", score: 1 };
      },
    }),
    workflowExecutor: createApiFixture<Pick<WorkflowEvaluationService, "run">>(),
  });
  return { service, asked };
}

describe("given a code evaluator run", () => {
  describe("when the run names the evaluator version it resolved", () => {
    /** @scenario A labelled code evaluator runs the code of the version it records */
    it("asks the evaluator module for that version's code", async () => {
      const { service, asked } = serviceRecordingCode();

      await service.run({
        projectId: "project-1",
        evaluatorType: "code/evaluator-1",
        data: { output: "hi" },
        evaluatorVersion: 3,
      });

      expect(asked[0]).toMatchObject({ evaluatorId: "evaluator-1", version: 3 });
    });
  });

  describe("when the run names no version", () => {
    it("asks for the latest code", async () => {
      const { service, asked } = serviceRecordingCode();

      await service.run({ projectId: "project-1", evaluatorType: "code/evaluator-1", data: {} });

      expect(asked[0]).not.toHaveProperty("version");
    });
  });
});
