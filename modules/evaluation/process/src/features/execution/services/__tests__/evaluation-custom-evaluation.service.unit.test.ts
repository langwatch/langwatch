/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import {
  CODE_ENGINE_ERROR_TYPES,
  type CodeEvaluatorExecutionInput,
  type EvaluatorApi,
  type EvaluatorWorkflowRun,
  WORKFLOW_ERROR_TYPE,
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

  describe("when the run carries the code a member is editing", () => {
    it("hands the evaluator module that code to run", async () => {
      const { service, asked } = serviceRecordingCode();
      const unsavedCode = {
        code: "class Code: ...",
        inputs: [{ identifier: "output", type: "str" }],
        outputs: [{ identifier: "passed", type: "bool" }],
      };

      await service.run({
        projectId: "project-1",
        evaluatorType: "code/evaluator-1",
        data: { output: "hi" },
        unsavedCode,
      });

      expect(asked[0]).toMatchObject({ unsaved: unsavedCode, data: { output: "hi" } });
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

describe("given a code evaluator whose code got no turn in the sandbox", () => {
  const busy = {
    status: "error" as const,
    error_type: CODE_ENGINE_ERROR_TYPES.busy,
    details: "Too many code evaluators are running at once.",
    traceback: [],
  };
  const service = EvaluationCustomEvaluationService.create({
    evaluators: createApiFixture<EvaluatorApi>({ executeCode: async () => busy }),
    workflowExecutor: createApiFixture<Pick<WorkflowEvaluationService, "run">>(),
  });
  const run = { projectId: "project-1", evaluatorType: "code/evaluator-1", data: {} };

  /** @scenario "A queued online run whose code got no turn is tried again" */
  it("throws a retryable refusal for a queued online run", async () => {
    const monitor = { id: "monitor-1", isGuardrail: false, queued: true, isThreadLevel: false };

    await expect(service.run({ ...run, monitor })).rejects.toMatchObject({
      code: "evaluator_execution_error",
      httpStatus: 503,
      retryable: true,
      meta: { retryAfterMs: 5_000, retryBacksOff: false },
    });
  });

  /** @scenario "A queued online run whose code got no turn is tried again" */
  it("answers the error to every other caller", async () => {
    expect(await service.run(run)).toEqual(busy);
  });
});

describe("given a workflow evaluator whose code got no turn in the sandbox", () => {
  const busy = {
    status: "error" as const,
    error_type: WORKFLOW_ERROR_TYPE,
    reason: "evaluator_busy",
    details: "Too many code evaluators are running at once.",
    traceback: [],
  };
  const service = EvaluationCustomEvaluationService.create({
    evaluators: createApiFixture<EvaluatorApi>({
      resolveWorkflowVersion: async () => ({ kind: "published" }),
    }),
    workflowExecutor: createApiFixture<Pick<WorkflowEvaluationService, "run">>({
      run: async () => ({ status: "error", result: busy }),
    }),
  });
  const run = { projectId: "project-1", evaluatorType: "custom/workflow_1", data: {} };

  /** @scenario "A workflow evaluator whose code got no turn is busy like a code evaluator" */
  it("throws a retryable refusal for a queued online run", async () => {
    const monitor = { id: "monitor-1", isGuardrail: false, queued: true, isThreadLevel: false };

    await expect(service.run({ ...run, monitor })).rejects.toMatchObject({
      code: "evaluator_execution_error",
      retryable: true,
      meta: { retryAfterMs: 5_000, retryBacksOff: false },
    });
  });

  /** @scenario "A workflow evaluator whose code got no turn is busy like a code evaluator" */
  it("answers the error to every other caller", async () => {
    expect(await service.run(run)).toEqual(busy);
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

describe("given a code or workflow evaluator run whose run key may still be pending", () => {
  const queued = { id: "monitor-1", isGuardrail: false, queued: true, isThreadLevel: false };

  describe("when the run is a queued online run", () => {
    /** @scenario "A queued online run waits for its run key in one place only" */
    it("asks the evaluator not to wait for a pending key, since the queue retries", async () => {
      const code = serviceRecordingCode();
      const workflow = serviceRecordingWorkflowRuns();

      await code.service.run({
        projectId: "project-1",
        evaluatorType: "code/evaluator-1",
        data: {},
        monitor: queued,
      });
      await workflow.service.run({
        projectId: "project-1",
        evaluatorType: "custom/workflow_1",
        data: {},
        monitor: queued,
      });

      expect(code.asked[0]).toMatchObject({ waitForPendingGrant: false });
      expect(workflow.ran[0]).toMatchObject({ waitForPendingGrant: false });
    });
  });

  describe("when the run is outside the queue", () => {
    /** @scenario "A run outside the queue waits for its run key inside the run, then ends as an error" */
    it("leaves the wait to the workflow module", async () => {
      const code = serviceRecordingCode();
      const workflow = serviceRecordingWorkflowRuns();

      await code.service.run({
        projectId: "project-1",
        evaluatorType: "code/evaluator-1",
        data: {},
      });
      await workflow.service.run({
        projectId: "project-1",
        evaluatorType: "custom/workflow_1",
        data: {},
      });

      expect(code.asked[0]).not.toHaveProperty("waitForPendingGrant");
      expect(workflow.ran[0]).not.toHaveProperty("waitForPendingGrant");
    });
  });
});

describe("given a caller that waits a set time for the answer", () => {
  /** @scenario "A guardrail names its own time limit to the engine" */
  it("names that time on a code run and on a workflow run", async () => {
    const code = serviceRecordingCode();
    const workflow = serviceRecordingWorkflowRuns();
    const run = { projectId: "project-1", data: {}, answerWithinMs: 28_000 };

    await code.service.run({ ...run, evaluatorType: "code/evaluator-1" });
    await workflow.service.run({ ...run, evaluatorType: "custom/workflow_1" });

    expect(code.asked[0]).toMatchObject({ answerWithinMs: 28_000 });
    expect(workflow.ran[0]).toMatchObject({ answerWithinMs: 28_000 });
  });
});
