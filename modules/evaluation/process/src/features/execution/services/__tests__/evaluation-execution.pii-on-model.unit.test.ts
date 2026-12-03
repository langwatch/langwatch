/**
 * The PII evaluator and guardrail on the PII model, as the evaluation runs them: the model's
 * answer shaped as the Presidio evaluator's result, its failure as an error, never langevals.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import {
  type DataPrivacyApi,
  type PiiEvaluationOnModel,
  type PiiEvaluationOnModelInput,
  PiiModelPlanRequiredError,
  PiiTextTooLongError,
} from "@langwatch/data-privacy-contract";
import type {
  EvaluatorApi,
  EvaluatorResultAugmentationInput,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";

const PII = "presidio/pii_detection";
const PROJECT_ID = "project-1";

const PRESIDIO_RESULT: SingleEvaluationResult = {
  status: "processed",
  score: 1,
  passed: false,
  details: "PII detected: PHONE_NUMBER (likelihood: 0.75)",
  raw_response: { results: [], anonymized: "call <PHONE_NUMBER>" },
};

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached by a PII check`);
  };
}

/** The execution over a scripted model answer and a recording langevals. */
function executionOver({
  answer,
  augment = (input) => input.result,
}: {
  /** What data-privacy answers, or the error it throws. */
  answer: PiiEvaluationOnModel | Error;
  augment?: (input: EvaluatorResultAugmentationInput) => SingleEvaluationResult;
}) {
  const asked: PiiEvaluationOnModelInput[] = [];
  const langevalsCalls: Parameters<LangevalsEvaluatorService["evaluate"]>[0][] = [];
  const augmented: EvaluatorResultAugmentationInput[] = [];
  const privacy = createApiFixture<DataPrivacyApi>({
    evaluatePiiOnModel: async (input) => {
      asked.push(input);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const deps: EvaluationExecutionDeps = {
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused("authz.authorizeInternal") },
    traces: {
      readTracesWithSpans: unused("traces.readTracesWithSpans"),
      readThreadsTraces: unused("traces.readThreadsTraces"),
    },
    spanDigest: { format: unused("spanDigest.format"), formatThread: unused("spanDigest.thread") },
    modelEnvResolver: { resolveForEvaluator: async () => ({}) },
    langevalsClient: {
      evaluate: async (input) => {
        langevalsCalls.push(input);
        return PRESIDIO_RESULT;
      },
    },
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: (input) => {
        augmented.push(input);
        return augment(input);
      },
    }),
    workflowExecutor: { run: unused("workflowExecutor.run") },
    judges: { judge: unused("judges.judge") },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: { isRouted: async () => false, isHostedOff: async () => false },
    installEnvironment: {},
    privacy,
  };
  return { service: EvaluationExecutionService.create(deps), asked, langevalsCalls, augmented };
}

const PHONE_AND_EMAIL: PiiEvaluationOnModel = {
  kind: "answered",
  findings: [
    { entity_type: "PHONE_NUMBER", score: 0.75, start: 8, end: 20 },
    { entity_type: "EMAIL_ADDRESS", score: 1, start: 30, end: 45 },
  ],
  anonymized: "call me <PHONE_NUMBER>\n\nor mail <EMAIL_ADDRESS>",
};

const DATA = { input: "call me +31612345678", output: "or mail ana@example.com" };

describe("given the PII evaluator on the PII model", () => {
  describe("when the model finds a phone number and an email address", () => {
    /** @scenario "A model answer is shaped as the Presidio evaluator's result" */
    it("fails with a score of 2, names each finding and never calls langevals", async () => {
      const run = executionOver({ answer: PHONE_AND_EMAIL });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
        idempotencyKey: "evaluation-1",
      });

      expect(result).toEqual({
        status: "processed",
        score: 2,
        passed: false,
        details: "PII detected: PHONE_NUMBER (likelihood: 0.75), EMAIL_ADDRESS (likelihood: 1)",
        raw_response: {
          results: PHONE_AND_EMAIL.findings,
          anonymized: PHONE_AND_EMAIL.anonymized,
        },
      });
      expect(run.langevalsCalls).toEqual([]);
      expect(run.asked).toEqual([
        {
          projectId: PROJECT_ID,
          text: "call me +31612345678\n\nor mail ana@example.com",
          entities: [
            "credit_card",
            "crypto",
            "email_address",
            "iban_code",
            "ip_address",
            "phone_number",
            "medical_license",
          ],
          minThreshold: 0.5,
          requestKey: "evaluation-1",
        },
      ]);
    });

    it("counts only the findings at or over the evaluator's threshold", async () => {
      const run = executionOver({ answer: PHONE_AND_EMAIL });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: { entities: { email_address: true, phone_number: false }, min_threshold: 0.8 },
      });

      expect(result).toMatchObject({ score: 1, passed: false });
      expect(run.asked[0]).toMatchObject({ minThreshold: 0.8 });
      expect(run.asked[0]?.entities).toContain("email_address");
      expect(run.asked[0]?.entities).not.toContain("phone_number");
    });
  });

  describe("when the model finds nothing", () => {
    /** @scenario "A clean model answer passes with a score of zero" */
    it("passes with a score of zero and no details", async () => {
      const run = executionOver({
        answer: { kind: "answered", findings: [], anonymized: DATA.input },
      });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: { input: "hello there" } },
      });

      expect(result).toMatchObject({ status: "processed", score: 0, passed: true, details: null });
    });
  });

  describe("when data-privacy answers that the check failed", () => {
    /** @scenario "A failed check ends the evaluation in error status" */
    it("ends in error status naming the reason and never calls langevals", async () => {
      const run = executionOver({ answer: { kind: "failed", reason: "timeout" } });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
      });

      expect(result).toMatchObject({ status: "error", error_type: "pii_model_timeout" });
      expect(run.langevalsCalls).toEqual([]);
    });

    /** @scenario "A PII guardrail check whose model call failed is an error decision" */
    it("hands the guardrail an error result, so its on-error policy decides", async () => {
      const run = executionOver({ answer: { kind: "failed", reason: "breaker_open" } });
      const check = EvaluationGuardrailCheckService.create({
        runner: { runEvaluation: (input) => run.service.executeForData(input) },
        ledger: { recordCost: async (input) => ({ id: input.id }) },
      });

      const outcome = await check.check({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: DATA,
        settings: {},
        direction: "request",
        guardrail: { id: "guardrail-1", name: "No PII", monitorId: "monitor-1" },
      });

      expect(outcome).toMatchObject({ result: { status: "error" } });
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when data-privacy refuses the check for the organization's plan", () => {
    /** @scenario "The refusal reaches the caller instead of a Presidio result" */
    it("fails with pii_model_plan_required and never calls langevals", async () => {
      const run = executionOver({ answer: new PiiModelPlanRequiredError({ selfHosted: false }) });

      await expect(
        run.service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: PII,
          data: { type: "default", data: DATA },
          settings: {},
        }),
      ).rejects.toMatchObject({ code: "pii_model_plan_required" });
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when data-privacy refuses the check for its length", () => {
    /** @scenario "The too long refusal reaches the caller" */
    it("fails with pii_text_too_long and never calls langevals", async () => {
      const run = executionOver({ answer: new PiiTextTooLongError({ maxCharacters: 1_000_000 }) });

      await expect(
        run.service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: PII,
          data: { type: "default", data: DATA },
          settings: {},
        }),
      ).rejects.toMatchObject({ code: "pii_text_too_long", httpStatus: 413 });
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when the input and output are both empty", () => {
    /** @scenario "An empty input and output pass without a call" */
    it("passes with a score of zero, asking neither the model nor langevals", async () => {
      const run = executionOver({ answer: PHONE_AND_EMAIL });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: { input: "  ", output: "" } },
      });

      expect(result).toMatchObject({ status: "processed", passed: true, score: 0 });
      expect(run.asked).toEqual([]);
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when the text holds a PII marker written at ingestion", () => {
    /** @scenario "A model answer still re-fails on values redacted at ingestion" */
    it("hands the model's result to the ingestion augmenter, which re-fails it", async () => {
      const run = executionOver({
        answer: { kind: "answered", findings: [], anonymized: "hi [PERSON_1]" },
        augment: ({ result }) =>
          result.status === "processed" ? { ...result, passed: false, score: 1 } : result,
      });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: { input: "hi [PERSON_1]" } },
      });

      expect(run.augmented).toHaveLength(1);
      expect(run.augmented[0]).toMatchObject({
        evaluatorType: PII,
        mappedData: { input: "hi [PERSON_1]" },
        result: { status: "processed", passed: true, score: 0 },
      });
      expect(result).toMatchObject({ passed: false, score: 1 });
    });
  });

  describe("when a PII guardrail is checked", () => {
    /** @scenario "A PII guardrail check runs on the model for a paid organization" */
    it("answers the guardrail from the model, through the same route", async () => {
      const run = executionOver({ answer: PHONE_AND_EMAIL });
      const check = EvaluationGuardrailCheckService.create({
        runner: { runEvaluation: (input) => run.service.executeForData(input) },
        ledger: { recordCost: async (input) => ({ id: input.id }) },
      });

      const outcome = await check.check({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: DATA,
        settings: {},
        direction: "request",
        guardrail: { id: "guardrail-1", name: "No PII", monitorId: "monitor-1" },
      });

      expect(outcome).toMatchObject({
        status: "evaluated",
        result: { status: "processed", passed: false, score: 2 },
      });
      expect(run.asked).toHaveLength(1);
      expect(run.langevalsCalls).toEqual([]);
    });
  });
});
