/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import type {
  CodeEvaluatorExecutionInput,
  EvaluatorApi,
  EvaluatorWorkflowRun,
} from "@langwatch/evaluator-contract";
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

/** evaluator-1's version 1 recorded workflow version 1; the workflow has since published 2. */
function serviceRecordingWorkflowRuns() {
  const ran: Parameters<WorkflowEvaluationService["run"]>[0][] = [];
  const service = EvaluationCustomEvaluationService.create({
    evaluators: createApiFixture<EvaluatorApi>({
      resolveWorkflowVersion: async ({ evaluatorId, version }): Promise<EvaluatorWorkflowRun> =>
        version === 1 && evaluatorId === "evaluator-1"
          ? { kind: "pinned", workflowVersionId: "workflow_1_v1" }
          : { kind: "published" },
    }),
    workflowExecutor: createApiFixture<Pick<WorkflowEvaluationService, "run">>({
      run: async (input) => {
        ran.push(input);
        return { status: "success", result: { status: "processed", score: 1 } };
      },
    }),
  });
  return { service, ran };
}

describe("given a workflow evaluator run", () => {
  describe("when its evaluator version recorded a workflow version and a newer one is published", () => {
    /** @scenario A workflow evaluator runs the workflow version its evaluator version records */
    it("runs the workflow at the recorded version", async () => {
      const { service, ran } = serviceRecordingWorkflowRuns();

      await service.run({
        projectId: "project-1",
        evaluatorType: "custom/workflow_1",
        data: { question: "hi" },
        evaluatorId: "evaluator-1",
        evaluatorVersion: 1,
      });

      expect(ran[0]).toMatchObject({ workflowId: "workflow_1", versionId: "workflow_1_v1" });
    });
  });

  describe("when no evaluator records a workflow version", () => {
    it("runs the published workflow version", async () => {
      const { service, ran } = serviceRecordingWorkflowRuns();

      await service.run({ projectId: "project-1", evaluatorType: "custom/workflow_1", data: {} });

      expect(ran[0]).not.toHaveProperty("versionId");
    });
  });
});
