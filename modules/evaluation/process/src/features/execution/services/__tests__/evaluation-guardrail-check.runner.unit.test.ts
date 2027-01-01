/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (code and workflow guardrails)
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  CODE_ENGINE_ERROR_TYPES,
  type EvaluatorApi,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import {
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
} from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock("@langwatch/observability", async (importOriginal) => {
  const keep = (...args: unknown[]) => void logged.push(args);
  const logger = { debug: keep, info: keep, warn: keep, error: keep };
  return { ...(await importOriginal<object>()), createLogger: () => logger };
});

const passing: SingleEvaluationResult = { status: "processed", passed: true };

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached by a code or workflow guardrail`);
  };
}

function guardrailsOverTheRealRunner() {
  const executeCode = vi.fn<EvaluatorApi["executeCode"]>(async () => passing);
  const runWorkflow = vi.fn<EvaluationExecutionDeps["workflowExecutor"]["run"]>(async () => ({
    status: "success" as const,
    result: passing,
  }));
  return guardrailsOver({ executeCode, runWorkflow });
}

/** A run that only ends when its signal aborts, like an engine call that honours cancellation. */
function hangsUntilAborted(input: { signal?: AbortSignal | undefined }): Promise<never> {
  return new Promise((_resolve, reject) => {
    input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

function guardrailsOver({
  executeCode = unused("evaluators.executeCode"),
  executeNative = unused("evaluators.executeNative"),
  runWorkflow = unused("workflowExecutor.run"),
}: {
  executeCode?: EvaluatorApi["executeCode"];
  executeNative?: EvaluatorApi["executeNative"];
  runWorkflow?: EvaluationExecutionDeps["workflowExecutor"]["run"];
}) {
  const deps: EvaluationExecutionDeps = {
    isSaas: true,
    runs: MemoryEvaluationRunRepository.create(),
    authz: createApiFixture<AuthzApi>({}),
    traces: createApiFixture<TraceApi>({}),
    spanDigest: {
      format: unused("spanDigest.format"),
      formatThread: unused("spanDigest.formatThread"),
    },
    modelEnvResolver: { resolveForEvaluator: unused("modelEnvResolver.resolveForEvaluator") },
    langevalsClient: { evaluate: unused("langevalsClient.evaluate") },
    evaluators: createApiFixture<EvaluatorApi>({
      executeCode,
      executeNative,
      augmentResult: ({ result }) => result,
      resolveWorkflowVersion: async () => ({ kind: "published" }),
    }),
    workflowExecutor: { run: runWorkflow },
    judges: createApiFixture<InstantEvalJudgeApi>({}),
    projectModels: { findModelToCall: async () => null },
    decisionModels: createApiFixture<ModelProviderApi>({}),
    comparisons: createApiFixture(),
    privacy: createApiFixture<DataPrivacyApi>({}),
    media: judgeFiles(),
    judgeRouting: {
      isRouted: unused("judgeRouting.isRouted"),
      isInstantRouted: unused("judgeRouting.isInstantRouted"),
      isHostedOff: unused("judgeRouting.isHostedOff"),
      isLangWatchJudgeOn: unused("judgeRouting.isLangWatchJudgeOn"),
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
  };
  const runner = EvaluationExecutionService.create(deps);
  const guardrails = EvaluationGuardrailCheckService.create({
    runner: { runEvaluation: (input) => runner.executeForData(input) },
    ledger: { recordCost: async (input) => ({ id: input.id }) },
  });

  return { guardrails, executeCode, runWorkflow };
}

const check = {
  projectId: "proj-1",
  settings: {},
  data: { input: "hello", output: "" },
  mappings: { mapping: { question: { source: "input" } }, expansions: [] },
  direction: "request" as const,
  guardrail: { id: "gr-1", name: "Guardrail", monitorId: "mon-1" },
};

describe("EvaluationGuardrailCheckService over the real runner", () => {
  describe("when the guardrail runs a code evaluator", () => {
    /** @scenario "a code evaluator guardrail runs with the variables its monitor maps" */
    it("runs the code evaluator with the mapped variables", async () => {
      const { guardrails, executeCode } = guardrailsOverTheRealRunner();

      const outcome = await guardrails.check({ ...check, evaluatorType: "code/evaluator_1" });

      expect(outcome).toEqual({ status: "evaluated", result: passing });
      expect(executeCode).toHaveBeenCalledWith(
        expect.objectContaining({
          evaluatorId: "evaluator_1",
          data: { input: "hello", output: "", question: "hello" },
        }),
      );
    });
  });

  describe("when the guardrail runs a saved workflow evaluator", () => {
    /** @scenario "a workflow evaluator guardrail runs its saved workflow" */
    it("runs the saved workflow with the call's input and the mapped variables", async () => {
      const { guardrails, runWorkflow } = guardrailsOverTheRealRunner();

      const outcome = await guardrails.check({
        ...check,
        evaluatorType: "workflow",
        workflowId: "workflow_1",
      });

      expect(outcome).toMatchObject({ status: "evaluated", result: { status: "processed" } });
      expect(runWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: "workflow_1",
          inputs: expect.objectContaining({ input: "hello", question: "hello" }),
        }),
      );
    });
  });
  describe("when the guardrail runs an exact check", () => {
    /** @scenario "A guardrail runs on the code engine within its own time" */
    it("runs its program, stopped after 10 seconds", async () => {
      const executeNative = vi.fn<EvaluatorApi["executeNative"]>(async () => passing);
      const { guardrails } = guardrailsOver({ executeNative });

      const outcome = await guardrails.check({ ...check, evaluatorType: "langevals/basic" });

      expect(outcome).toEqual({ status: "evaluated", result: passing });
      expect(executeNative).toHaveBeenCalledWith(
        expect.objectContaining({ exactCheck: expect.objectContaining({ timeoutMs: 10_000 }) }),
      );
    });

    const throwing = (error: Error) => async (): Promise<never> => {
      throw error;
    };
    const failing = (errorType: string) => async (): Promise<SingleEvaluationResult> => ({
      status: "error",
      error_type: errorType,
      details: "stopped",
      traceback: [],
    });

    /** @scenario "A guardrail whose check got no answer follows its failure mode" */
    it.each([
      [
        "the engine has no room",
        throwing(new WorkflowExecutionFailedError({ meta: { upstreamStatus: 503 } })),
      ],
      ["every run slot is taken", failing(CODE_ENGINE_ERROR_TYPES.busy)],
      ["the sandbox stopped it", failing(CODE_ENGINE_ERROR_TYPES.timeout)],
      ["the engine did not answer", throwing(new WorkflowExecutionTimedOutError({ timeoutMs: 1 }))],
    ])("has no verdict when %s, and does not ask langevals", async (_case, executeNative) => {
      const { guardrails } = guardrailsOver({ executeNative });

      await expect(
        guardrails.check({ ...check, evaluatorType: "langevals/basic" }),
      ).resolves.toEqual({ status: "stopped", by: "deadline" });
    });

    /** @scenario "A guardrail whose check got no answer follows its failure mode" */
    it("logs why there was no answer, and not the error's text", async () => {
      logged.length = 0;
      const error = new WorkflowExecutionFailedError({
        reasons: [new Error("could not read: your refund")],
        meta: { upstreamStatus: 503 },
      });
      const { guardrails } = guardrailsOver({ executeNative: throwing(error) });

      await guardrails.check({ ...check, evaluatorType: "langevals/basic" });

      expect(logged).toContainEqual([
        expect.objectContaining({
          projectId: check.projectId,
          guardrailId: check.guardrail.id,
          evaluatorType: "langevals/basic",
          engine: "code",
          code: expect.any(String),
        }),
        "guardrail check got no answer from the code engine",
      ]);
      expect(JSON.stringify(logged)).not.toContain("your refund");
    });

    /** @scenario "A guardrail whose check got no answer follows its failure mode" */
    it("keeps a failure of the program as its result", async () => {
      const { guardrails } = guardrailsOver({
        executeNative: failing(CODE_ENGINE_ERROR_TYPES.raised),
      });

      await expect(
        guardrails.check({ ...check, evaluatorType: "langevals/basic" }),
      ).resolves.toMatchObject({ status: "evaluated", result: { status: "error" } });
    });
  });

  describe("when the caller cancels a code evaluator guardrail", () => {
    /** @scenario "the caller's cancellation reaches the evaluator" */
    it("aborts the signal the code evaluator runs under", async () => {
      const executeCode = vi.fn<EvaluatorApi["executeCode"]>(hangsUntilAborted);
      const { guardrails } = guardrailsOver({
        executeCode,
        runWorkflow: unused("workflowExecutor.run"),
      });
      const caller = new AbortController();

      const outcome = guardrails.check({
        ...check,
        evaluatorType: "code/evaluator_1",
        signal: caller.signal,
      });
      await vi.waitFor(() => expect(executeCode).toHaveBeenCalled());
      caller.abort();

      await expect(outcome).resolves.toEqual({ status: "stopped", by: "cancelled" });
      expect(executeCode.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    });
  });

  describe("when a workflow evaluator guardrail runs past its deadline", () => {
    /** @scenario "the control plane stops a request-direction check at 12 seconds" */
    it("aborts the signal the saved workflow runs under", async () => {
      const runWorkflow =
        vi.fn<EvaluationExecutionDeps["workflowExecutor"]["run"]>(hangsUntilAborted);
      const { guardrails } = guardrailsOver({
        executeCode: unused("evaluators.executeCode"),
        runWorkflow,
      });

      const outcome = await guardrails.check({
        ...check,
        evaluatorType: "workflow",
        workflowId: "workflow_1",
        deadlineMs: 10,
      });

      expect(outcome).toEqual({ status: "stopped", by: "deadline" });
      expect(runWorkflow.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    });
  });
});
