/**
 * @vitest-environment node
 */

import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { WorkflowEvaluationService } from "../workflow-evaluation.service.ts";

function stubWorkflows(run: WorkflowApi["run"]): Pick<WorkflowApi, "run"> {
  return { run };
}

describe("WorkflowEvaluationService.run", () => {
  describe("given the target trace has no usable parent link", () => {
    describe("when the evaluator workflow is dispatched to nlpgo", () => {
      /** @scenario "An evaluator workflow emits no spans when the target trace has no parent link" */
      it("asks nlpgo not to emit spans", async () => {
        const run = vi
          .fn()
          .mockResolvedValue({ result: { status: "processed" }, status: "success" });
        const workflows = stubWorkflows(run);

        await WorkflowEvaluationService.create(workflows).run({
          workflowId: "workflow-1",
          projectId: "project-1",
          inputs: {},
        });

        expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: true }));
      });
    });

    describe("when a parent link is present", () => {
      it("does not ask nlpgo to suppress spans", async () => {
        const run = vi
          .fn()
          .mockResolvedValue({ result: { status: "processed" }, status: "success" });
        const workflows = stubWorkflows(run);

        await WorkflowEvaluationService.create(workflows).run({
          workflowId: "workflow-1",
          projectId: "project-1",
          inputs: {},
          parentTrace: {
            traceId: "0af7651916cd43dd8448eb211c80319c",
            parentSpanId: "b7ad6b7169203331",
          },
        });

        expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: false }));
      });
    });
  });

  describe("given the workflow fails with an error carrying a stack trace", () => {
    describe("when the failure is mapped for the caller", () => {
      /** @scenario "A workflow evaluation failure returns no server stack trace" */
      it("reports the failure with no message or stack off the caught error", async () => {
        const workflows = stubWorkflows(() =>
          Promise.reject(
            new Error("ENOENT: no such file or directory, open '/srv/langwatch/secrets.env'"),
          ),
        );

        const outcome = await WorkflowEvaluationService.create(workflows).run({
          workflowId: "workflow-1",
          projectId: "project-1",
          inputs: {},
        });

        const serialised = JSON.stringify(outcome);
        expect(serialised).not.toContain("/srv/langwatch");
        expect(serialised).not.toContain("workflow-evaluation.adapter");
        expect(outcome.status).toBe("error");
        expect(outcome.result).toMatchObject({
          status: "error",
          details: "Workflow execution failed",
          error_type: "WORKFLOW_ERROR",
          traceback: [],
        });
      });
    });
  });

  describe("given the caller has already stopped waiting", () => {
    /** @scenario "the control plane stops a request-direction check at its 800ms deadline" */
    it("starts no workflow run and answers an error result", async () => {
      const run = vi.fn<WorkflowApi["run"]>();
      const caller = new AbortController();
      caller.abort();

      const outcome = await WorkflowEvaluationService.create(stubWorkflows(run)).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
        signal: caller.signal,
      });

      expect(outcome.status).toBe("error");
      expect(run).not.toHaveBeenCalled();
    });
  });
});
