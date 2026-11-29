/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (code and workflow guardrails)
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";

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
  const deps: EvaluationExecutionDeps = {
    runs: MemoryEvaluationRunRepository.create(),
    authz: createApiFixture<AuthzApi>({}),
    traces: createApiFixture<TraceApi>({}),
    spanDigest: {
      format: unused("spanDigest.format"),
      formatThread: unused("spanDigest.formatThread"),
    },
    modelEnvResolver: { resolveForEvaluator: unused("modelEnvResolver.resolveForEvaluator") },
    langevalsClient: { evaluate: unused("langevalsClient.evaluate") },
    evaluators: createApiFixture<EvaluatorApi>({ executeCode }),
    workflowExecutor: { run: runWorkflow },
    judges: createApiFixture<InstantEvalJudgeApi>({}),
    decisionModels: createApiFixture<ModelProviderApi>({}),
    judgeRouting: {
      isRouted: unused("judgeRouting.isRouted"),
      isHostedOff: unused("judgeRouting.isHostedOff"),
    },
    installEnvironment: {},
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
});
