/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (latency budget, parallel guardrails)
 */
import type { EvaluationCostRecord, RunEvaluatorInput } from "@langwatch/evaluation-contract";
import {
  CODE_ENGINE_ERROR_TYPES,
  type SingleEvaluationResult,
  WORKFLOW_ERROR_TYPE,
} from "@langwatch/evaluator-contract";
import { instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { instantEvalJudgeResult } from "../../../../rules/instant-eval-judge-result.rules.ts";
import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";

const failing: SingleEvaluationResult = {
  status: "processed",
  passed: false,
  details: "PII detected",
  cost: { amount: 0.01, currency: "USD" },
};

function serviceRunning(run: (input: RunEvaluatorInput) => Promise<SingleEvaluationResult>) {
  const recordCost = vi.fn(async (input: EvaluationCostRecord) => ({ id: input.id }));
  const runEvaluation = vi.fn(run);
  const service = EvaluationGuardrailCheckService.create({
    runner: { runEvaluation },
    ledger: { recordCost },
  });

  return { service, recordCost, runEvaluation };
}

const checkInput = {
  projectId: "proj-1",
  evaluatorType: "langevals/basic",
  settings: {},
  data: { input: "hello", output: "" },
  direction: "request" as const,
  guardrail: { id: "gr-pii", name: "PII", monitorId: "mon-pii" },
};

describe("EvaluationGuardrailCheckService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the evaluator ignores the abort and outlives the deadline", () => {
    /** @scenario "a guardrail check answers by its deadline even when the evaluator ignores the abort" */
    it("answers stopped by the deadline and aborts the run's signal", async () => {
      let seen: AbortSignal | undefined;
      const { service } = serviceRunning((input) => {
        seen = input.signal;
        return new Promise<never>(() => undefined);
      });

      const outcome = service.check({ ...checkInput, deadlineMs: 800 });
      await vi.advanceTimersByTimeAsync(800);

      await expect(outcome).resolves.toEqual({ status: "stopped", by: "deadline" });
      expect(seen?.aborted).toBe(true);
    });
  });

  describe("when the check names its deadline", () => {
    /** @scenario "A guardrail names its own time limit to the engine" */
    it("tells the evaluator how long the caller waits", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({ ...checkInput, deadlineMs: 12_000 });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ answerWithinMs: 12_000 }),
      );
    });
  });

  describe("when the evaluator's code finds no free slot", () => {
    const busy = { status: "error" as const, details: "try again", traceback: [] as string[] };

    /** @scenario "a guardrail whose code found no free slot follows its failure mode" */
    it.each([
      ["code/evaluator_1", { ...busy, error_type: CODE_ENGINE_ERROR_TYPES.busy }],
      ["workflow", { ...busy, error_type: WORKFLOW_ERROR_TYPE, reason: "evaluator_busy" }],
    ])("answers a %s evaluator as not run, so the call can be sent again", async (type, result) => {
      const { service, recordCost } = serviceRunning(async () => result);

      await expect(service.check({ ...checkInput, evaluatorType: type })).resolves.toEqual({
        status: "stopped",
        by: "deadline",
      });
      expect(recordCost).not.toHaveBeenCalled();
    });

    it("keeps another failure of the code as its result", async () => {
      const result = { ...busy, error_type: CODE_ENGINE_ERROR_TYPES.raised };
      const { service } = serviceRunning(async () => result);

      await expect(
        service.check({ ...checkInput, evaluatorType: "code/evaluator_1" }),
      ).resolves.toEqual({ status: "evaluated", result });
    });
  });

  describe("when the caller has already aborted", () => {
    it("answers cancelled without running the evaluator", async () => {
      const caller = new AbortController();
      caller.abort();
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await expect(service.check({ ...checkInput, signal: caller.signal })).resolves.toEqual({
        status: "stopped",
        by: "cancelled",
      });
      expect(runEvaluation).not.toHaveBeenCalled();
    });
  });

  describe("when the evaluator answers", () => {
    /** @scenario "a guardrail's cost is recorded after the verdict and survives the cancellation" */
    it("returns the result and records its cost against the monitor", async () => {
      const { service, recordCost } = serviceRunning(async () => failing);

      await expect(service.check(checkInput)).resolves.toEqual({
        status: "evaluated",
        result: failing,
      });
      await vi.waitFor(() => expect(recordCost).toHaveBeenCalledTimes(1));
      expect(recordCost).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          costType: "GUARDRAIL",
          referenceType: "CHECK",
          referenceId: "mon-pii",
          amount: 0.01,
          extraInfo: { guardrail_id: "gr-pii", decision: "block" },
        }),
      );
    });
  });

  /** @scenario "A guardrail's call names the online evaluation it is made for" */
  it("names its online evaluation on the run it charges", async () => {
    const { service, runEvaluation } = serviceRunning(async () => failing);

    await service.check(checkInput);

    expect(runEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ onlineEvaluation: { id: "mon-pii", name: "PII" } }),
    );
  });

  describe("when the guardrail runs a code, workflow or custom evaluator", () => {
    const mappings = {
      mapping: {
        question: { source: "input" },
        answer: { source: "output" },
        sources: { source: "contexts" },
      },
      expansions: [],
    };

    /** @scenario "a code evaluator guardrail runs with the variables its monitor maps" */
    it.each(["code/evaluator_1", "custom/workflow_1", "workflow"])(
      "dispatches %s on the custom path with the mapped variables",
      async (evaluatorType) => {
        const { service, runEvaluation } = serviceRunning(async () => failing);

        await service.check({ ...checkInput, evaluatorType, mappings });

        expect(runEvaluation).toHaveBeenCalledWith(
          expect.objectContaining({
            evaluatorType,
            data: {
              type: "custom",
              data: { input: "hello", output: "", question: "hello", answer: "" },
            },
          }),
        );
      },
    );

    /** @scenario "a guardrail reads a legacy monitor mapping like an online evaluation does" */
    it("migrates a legacy mapping before reading its variables", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({
        ...checkInput,
        evaluatorType: "code/evaluator_1",
        mappings: { question: "trace.input" },
      });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { type: "custom", data: { input: "hello", output: "", question: "hello" } },
        }),
      );
    });

    it("forwards the saved workflow a workflow evaluator runs", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({ ...checkInput, evaluatorType: "workflow", workflowId: "workflow_1" });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorType: "workflow", workflowId: "workflow_1" }),
      );
    });

    /** @scenario "The evaluate API and guardrails name the saved evaluator they run" */
    it("names the saved evaluator a workflow guardrail runs", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({
        ...checkInput,
        evaluatorType: "workflow",
        workflowId: "workflow_1",
        evaluatorId: "evaluator_1",
      });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ workflowId: "workflow_1", evaluatorId: "evaluator_1" }),
      );
    });

    it("passes input and output when the monitor maps nothing", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({ ...checkInput, evaluatorType: "code/evaluator_1", mappings: null });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { type: "custom", data: { input: "hello", output: "" } },
        }),
      );
    });
  });

  describe("when the guardrail runs a built-in evaluator", () => {
    /** @scenario "a built-in evaluator guardrail keeps the input and output fields" */
    it("dispatches it on the built-in path over input and output", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check({
        ...checkInput,
        mappings: { mapping: { question: { source: "input" } }, expansions: [] },
      });

      expect(runEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { type: "default", data: { input: "hello", output: "" } },
        }),
      );
    });
  });

  describe("when the judge errors after a paid call", () => {
    /** @scenario "A judge call billed before it skipped keeps that price as the evaluation's cost" */
    it("still records the billed price against the monitor", async () => {
      const billedError = instantEvalJudgeResult({
        judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "is it polite?" } },
        judgement: instantEvalSkipped("classifier_failed"),
        priceUsd: 0.0257725,
      });
      const { service, recordCost } = serviceRunning(async () => billedError);

      await service.check(checkInput);

      await vi.waitFor(() => expect(recordCost).toHaveBeenCalledTimes(1));
      expect(recordCost).toHaveBeenCalledWith(
        expect.objectContaining({
          referenceId: "mon-pii",
          amount: 0.0257725,
          currency: "USD",
          extraInfo: { guardrail_id: "gr-pii", decision: "error" },
        }),
      );
    });
  });

  describe("when the check names its direction", () => {
    /** @scenario "A guardrail passes its direction to the evaluation" */
    it.each(["request", "response", "stream_chunk"] as const)(
      "runs the evaluation with the %s direction",
      async (direction) => {
        const { service, runEvaluation } = serviceRunning(async () => failing);

        await service.check({ ...checkInput, direction });

        expect(runEvaluation).toHaveBeenCalledWith(
          expect.objectContaining({ guardrailDirection: direction }),
        );
      },
    );
  });

  describe("when the guardrail's evaluator reads its own inputs", () => {
    /** @scenario "a workflow, custom or code guardrail reads the guardrail's fields as sent" */
    it.each(["custom/workflow_1", "workflow", "code/evaluator_1"])(
      "sends %s the fields in the custom data shape",
      async (evaluatorType) => {
        const { service, runEvaluation } = serviceRunning(async () => failing);

        await service.check({
          ...checkInput,
          evaluatorType,
          data: { input: "hi", output: "there" },
        });

        expect(runEvaluation.mock.calls[0]?.[0].data).toEqual({
          type: "custom",
          data: { input: "hi", output: "there" },
        });
      },
    );

    /** @scenario "a workflow, custom or code guardrail reads the guardrail's fields as sent" */
    it("sends a built-in evaluator the default data shape", async () => {
      const { service, runEvaluation } = serviceRunning(async () => failing);

      await service.check(checkInput);

      expect(runEvaluation.mock.calls[0]?.[0].data).toEqual({
        type: "default",
        data: { input: "hello", output: "" },
      });
    });
  });
});
