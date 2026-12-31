/**
 * @vitest-environment node
 */

import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { evaluatorFailureHintOf } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  WorkflowEngineNotConfiguredError,
  WorkflowExecutionFailedError,
  WorkflowResultTooLargeError,
  type WorkflowApi,
} from "@langwatch/workflow-contract";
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

        expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: true }), {});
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

        expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: false }), {});
      });
    });
  });

  describe("given an online evaluation runs the workflow", () => {
    /** @scenario "A judge call's spend row names the online evaluation it was made for" */
    it("names the evaluation to the workflow module, which writes its nodes' spend", async () => {
      const onlineEvaluation = { id: "monitor-1", name: "Tone of voice" };
      const run = vi.fn().mockResolvedValue({ result: { status: "processed" }, status: "success" });

      await WorkflowEvaluationService.create(stubWorkflows(run)).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
        onlineEvaluation,
      });

      expect(run).toHaveBeenCalledWith(expect.anything(), { onlineEvaluation });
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

  describe("given the workflow fails because its model provider refused the key", () => {
    /** @scenario "A customer's own error message never decides its cause" */
    it("reports a workflow failure and none of the caught text", async () => {
      const workflows = stubWorkflows(() =>
        Promise.reject(new Error("Error code: 401 - Incorrect API key provided: sk-ab**yz")),
      );

      const outcome = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(outcome.result).toMatchObject({
        status: "error",
        details: "Workflow execution failed",
      });
      expect(JSON.stringify(outcome)).not.toContain("sk-ab");
    });
  });

  describe("given a failed node answers an error naming a rate limit and no result", () => {
    /** @scenario "A customer's own error message never decides its cause" */
    it("reports the workflow's own error message", async () => {
      const workflows = stubWorkflows(() =>
        Promise.resolve({
          status: "error",
          error: { message: "Error code: 429 - Rate limit reached for requests" },
        } as never),
      );

      const outcome = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(outcome.result).toMatchObject({
        status: "error",
        details: "Error code: 429 - Rate limit reached for requests",
        reason: "evaluator_error",
      });
    });
  });

  describe("given a node of the workflow failed with an error naming 401", () => {
    const message = "Error code: 401 - order has no items";

    /** @scenario "A workflow's failed model call is filed by the provider's error" */
    it.each([
      [
        "llm_error",
        "evaluator_credential_invalid",
        evaluatorFailureHintOf("evaluator_credential_invalid"),
      ],
      ["code_error", "evaluator_error", message],
    ])("files a %s under %s", async (type, reason, details) => {
      const workflows = stubWorkflows(() =>
        Promise.resolve({ status: "error", error: { type, message } } as never),
      );

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).toMatchObject({ error_type: "WORKFLOW_ERROR", reason, details });
    });
  });

  describe("given a model node failed with a 500", () => {
    /** @scenario "A model provider's own 500 is filed as the provider being unavailable" */
    it.each([
      ["500 Internal Server Error", { upstream_status: 500 }, "evaluator_provider_unavailable"],
      [
        "The server had an error while processing your request",
        { upstream_status: 500 },
        "evaluator_provider_unavailable",
      ],
      ["Rate limit reached", { upstream_status: 500 }, "evaluator_rate_limited"],
      ["500 Internal Server Error", {}, "evaluator_internal_error"],
    ] as const)('files "%s" with %j as %s', async (message, status, reason) => {
      const error = { type: "llm_error", message, ...status };
      const workflows = stubWorkflows(() => Promise.resolve({ status: "error", error } as never));

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).toMatchObject({ reason, details: evaluatorFailureHintOf(reason) });
    });
  });

  describe("given the code of a node got no turn in the sandbox", () => {
    /** @scenario "A workflow evaluator whose code got no turn is busy like a code evaluator" */
    it("reads as busy, with what to do", async () => {
      const error = { type: "code_runner_busy", message: "too many code blocks are running" };
      const workflows = stubWorkflows(() => Promise.resolve({ status: "error", error } as never));

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).toMatchObject({
        status: "error",
        reason: "evaluator_busy",
        details: evaluatorFailureHintOf("evaluator_busy"),
      });
    });
  });

  describe("given a server that cannot run the workflow", () => {
    const unresolved = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND acme-nlp"), { code: "ENOTFOUND" }),
    });
    const nodeFailed = (type: string, message: string) => () =>
      Promise.resolve({ status: "error", error: { type, message } } as never);

    /** @scenario "A code evaluator or a workflow this server cannot run says what is missing" */
    it.each([
      [
        "NLP service",
        () => Promise.reject(new WorkflowEngineNotConfiguredError("no engine for project-1")),
      ],
      ["NLP service", () => Promise.reject(unresolved)],
      ["switched off", nodeFailed("code_runner_error", "code blocks are disabled: readable")],
      ["no Python", nodeFailed("code_runner_unavailable", "no code runner configured")],
    ])("says what is missing: %s", async (missing, run) => {
      const { result, status } = await WorkflowEvaluationService.create(stubWorkflows(run)).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(status).toBe("error");
      expect(result).toMatchObject({
        status: "error",
        error_type: "WORKFLOW_ERROR",
        reason: "evaluator_cannot_run",
        details: expect.stringContaining(missing),
      });
    });
  });

  describe("given the caller waits a set time for the answer", () => {
    /** @scenario "A guardrail names its own time limit to the engine" */
    it("names that time to the workflow module", async () => {
      const run = vi.fn().mockResolvedValue({ result: { status: "processed" }, status: "success" });

      await WorkflowEvaluationService.create(stubWorkflows(run)).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
        answerWithinMs: 12_000,
      });

      expect(run).toHaveBeenCalledWith(expect.anything(), { timeoutMs: 12_000 });
    });
  });

  describe("given the engine never finished the run", () => {
    /** @scenario "A run the engine never finished is not filed as the customer's own error" */
    it.each([
      ["could not be reached", new TypeError("fetch failed")],
      ["answered with an error", new WorkflowExecutionFailedError()],
    ])("files an engine that %s as our own failure", async (_name, error) => {
      const workflows = stubWorkflows(() => Promise.reject(error));

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).toMatchObject({
        details: "Workflow execution failed",
        reason: "evaluator_internal_error",
      });
    });

    it("names no cause for a failure that is the customer's to fix", async () => {
      const workflows = stubWorkflows(() => Promise.reject(new WorkflowResultTooLargeError()));

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).not.toHaveProperty("reason");
    });
  });

  describe("given a finished workflow whose answer is no verdict", () => {
    it.each([[null], [{ details: 42 }]])("files %j as the workflow's own error", async (answer) => {
      const workflows = stubWorkflows(() =>
        Promise.resolve({ status: "success", result: answer } as never),
      );

      const { result } = await WorkflowEvaluationService.create(workflows).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
      });

      expect(result).toMatchObject({
        details: "Workflow execution failed",
        reason: "evaluator_error",
      });
    });
  });

  describe("given the caller has already stopped waiting", () => {
    /** @scenario "the control plane stops a request-direction check at 12 seconds" */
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
      expect(outcome.result).not.toHaveProperty("reason");
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe("given a run that is still going when the caller stops waiting", () => {
    /** @scenario "A test stops starting calls once its time is up" */
    /** @scenario "a workflow evaluator's engine call stops at the guardrail deadline" */
    it("hands the run the caller's signal, so aborting it stops the engine call", async () => {
      const caller = new AbortController();
      const run = vi.fn<WorkflowApi["run"]>(
        (_input, opts) =>
          new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener("abort", () => reject(opts.signal?.reason));
          }),
      );

      const outcome = WorkflowEvaluationService.create(createApiFixture<WorkflowApi>({ run })).run({
        workflowId: "workflow-1",
        projectId: "project-1",
        inputs: {},
        signal: caller.signal,
      });
      caller.abort();

      expect((await outcome).status).toBe("error");
      expect(run).toHaveBeenCalledWith(expect.anything(), { signal: caller.signal });
    });
  });
});

describe("WorkflowEvaluationService.run when the run key's grants have not landed", () => {
  const input = { workflowId: "workflow-1", projectId: "project-1", inputs: {} };

  /** @scenario "An online run whose run key is still waiting for its access is retried, not recorded as an error" */
  /** @scenario "A queued online run waits for its run key in one place only" */
  it("throws the retryable refusal so the queued run is tried again, with no wait inside", async () => {
    const refusal = new AuthzGrantNotConfirmedError({ retryable: true });
    const run = vi.fn<WorkflowApi["run"]>().mockRejectedValue(refusal);

    await expect(
      WorkflowEvaluationService.create(stubWorkflows(run)).run({
        ...input,
        waitForPendingGrant: false,
      }),
    ).rejects.toBe(refusal);
    expect(run).toHaveBeenCalledWith(expect.anything(), { waitForPendingGrant: false });
  });

  /** @scenario "A run outside the queue waits for its run key inside the run, then ends as an error" */
  it("answers an error result once the workflow module's own wait gave up", async () => {
    const refusal = new AuthzGrantNotConfirmedError({ retryable: true });
    const run = vi.fn<WorkflowApi["run"]>().mockRejectedValue(refusal);

    await expect(
      WorkflowEvaluationService.create(stubWorkflows(run)).run(input),
    ).resolves.toMatchObject({ status: "error", result: { error_type: "WORKFLOW_ERROR" } });
    expect(run).toHaveBeenCalledWith(expect.anything(), {});
  });

  /** @scenario "A run key refused for any other reason still ends as an error result" */
  it("answers an error result when a retry would not help", async () => {
    const refusal = new AuthzGrantNotConfirmedError({ retryable: false });
    const workflows = stubWorkflows(vi.fn().mockRejectedValue(refusal));

    await expect(WorkflowEvaluationService.create(workflows).run(input)).resolves.toMatchObject({
      status: "error",
      result: { status: "error", error_type: "WORKFLOW_ERROR" },
    });
  });
});
