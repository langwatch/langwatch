/**
 * The PII evaluator and guardrail on the PII model, as the evaluation runs them: the model's
 * answer shaped as the Presidio evaluator's result, its failure as an error, never langevals.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { dataPrivacyOverMemory } from "@langwatch/data-privacy-process/testing";
import type {
  EvaluatorApi,
  EvaluatorResultAugmentationInput,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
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
  details: "PII detected: [PHONE_NUMBER] (likelihood: 0.75)",
  raw_response: { results: [], anonymized: "call <PHONE_NUMBER>" },
};

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached by a PII check`);
  };
}

/** The execution over the real data-privacy module, a fake model and a recording langevals. */
async function executionOver({
  augment = (input) => input.result,
  ...organization
}: Parameters<typeof dataPrivacyOverMemory>[0] & {
  augment?: (input: EvaluatorResultAugmentationInput) => SingleEvaluationResult;
} = {}) {
  const { app: privacy, modelCalls, priced } = await dataPrivacyOverMemory(organization);
  const langevalsCalls: Parameters<LangevalsEvaluatorService["evaluate"]>[0][] = [];
  const augmented: EvaluatorResultAugmentationInput[] = [];
  const deps: EvaluationExecutionDeps = {
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused("authz.authorizeInternal") },
    traces: {
      readTracesWithSpans: unused("traces.readTracesWithSpans"),
      readThreadsTraces: unused("traces.readThreadsTraces"),
    },
    spanDigest: { format: unused("spanDigest.format"), formatThread: unused("spanDigest.thread") },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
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
    judges: {
      judge: unused("judges.judge"),
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    installEnvironment: {},
    privacy,
  };
  const service = EvaluationExecutionService.create(deps);
  return { service, modelCalls, priced, langevalsCalls, augmented };
}

const DATA = { input: "call me +31612345678", output: "or mail ana@example.com" };

describe("given the PII evaluator on the PII model", () => {
  describe("when the model finds a phone number and an email address", () => {
    /** @scenario "A model answer is shaped as the Presidio evaluator's result" */
    it("fails with a score of 2, names each finding and never calls langevals", async () => {
      const run = await executionOver();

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
        details: "PII detected: [PHONE_NUMBER] (likelihood: 0.75), [EMAIL_ADDRESS] (likelihood: 1)",
        raw_response: {
          results: [
            { entity_type: "PHONE_NUMBER", score: 0.75, start: 8, end: 20 },
            { entity_type: "EMAIL_ADDRESS", score: 1, start: 30, end: 45 },
          ],
          anonymized: "call me <PHONE_NUMBER>\n\nor mail <EMAIL_ADDRESS>",
        },
        cost: { currency: "USD", amount: expect.closeTo(45 * 0.0000005, 12) },
      });
      expect(run.langevalsCalls).toEqual([]);
      expect(await run.priced()).toHaveLength(1);
      expect(run.modelCalls()).toMatchObject([
        {
          projectId: PROJECT_ID,
          texts: ["call me +31612345678\n\nor mail ana@example.com"],
          entities: [
            "credit_card",
            "crypto",
            "email_address",
            "iban_code",
            "ip_address",
            "phone_number",
            "medical_license",
            "in_aadhaar",
            "br_cpf",
          ],
          minThreshold: 0.5,
        },
      ]);
    });

    it("counts only the findings at or over the evaluator's threshold", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: { entities: { email_address: true, phone_number: false }, min_threshold: 0.8 },
      });

      expect(result).toMatchObject({ score: 1, passed: false });
      expect(run.modelCalls()[0]).toMatchObject({ minThreshold: 0.8 });
      expect(run.modelCalls()[0]?.entities).toContain("email_address");
      expect(run.modelCalls()[0]?.entities).not.toContain("phone_number");
    });
  });

  describe("when the check is billed by the PII model meter", () => {
    /** @scenario "A PII evaluation's cost is what the PII model meter bills for it" */
    it("carries the metered price as its cost on a paid organization", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
      });

      const [fact] = await run.priced();
      expect(fact).toMatchObject({ characters: 45, priceNanoUsd: 45 * 500 });
      expect(result).toMatchObject({
        cost: { currency: "USD", amount: expect.closeTo(45 * 0.0000005, 12) },
      });
    });

    /** @scenario "A PII evaluation's cost is what the PII model meter bills for it" */
    it.each([
      ["on the free list", { freeListed: true }],
      ["self-hosted", { selfHosted: true }],
    ])("carries a cost of 0 %s", async (_name, organization) => {
      const run = await executionOver(organization);

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
      });

      expect(result).toMatchObject({ cost: { currency: "USD", amount: 0 } });
    });
  });

  describe("when the text holds an Aadhaar number and a CPF the model does not know", () => {
    const IDS = { input: "Aadhaar 2345 6789 0124", output: "CPF 123.456.789-09" };

    /** @scenario "A check on default settings flags an Aadhaar number and a CPF" */
    it("fails on default settings, naming both", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: {},
      });

      expect(result).toMatchObject({
        status: "processed",
        score: 2,
        passed: false,
        details: "PII detected: [IN_AADHAAR] (likelihood: 1), [BR_CPF] (likelihood: 1)",
      });
    });

    /** @scenario "A saved check keeps its own Aadhaar choice and gains the CPF default" */
    it("keeps a saved Aadhaar switch off and reads the missing CPF switch as on", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: { entities: { email_address: true, in_aadhaar: false } },
      });

      expect(result).toMatchObject({
        score: 1,
        passed: false,
        details: "PII detected: [BR_CPF] (likelihood: 1)",
      });
    });
  });

  describe("when the model finds nothing", () => {
    /** @scenario "A clean model answer passes with a score of zero" */
    it("passes with a score of zero and no details", async () => {
      const run = await executionOver();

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
      const run = await executionOver({ failures: ["aborted", "aborted"] });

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
      const run = await executionOver({ failures: ["refused", "refused"] });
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
      const run = await executionOver({ paid: false });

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
      const run = await executionOver();

      await expect(
        run.service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: PII,
          data: { type: "default", data: { input: "x".repeat(1_000_001) } },
          settings: {},
        }),
      ).rejects.toMatchObject({ code: "pii_text_too_long", httpStatus: 413 });
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when the input and output are both empty", () => {
    /** @scenario "An empty input and output pass without a call" */
    it("passes with a score of zero, asking neither the model nor langevals", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: { input: "  ", output: "" } },
      });

      expect(result).toMatchObject({ status: "processed", passed: true, score: 0 });
      expect(run.modelCalls()).toEqual([]);
      expect(run.langevalsCalls).toEqual([]);
    });
  });

  describe("when the text holds a PII marker written at ingestion", () => {
    /** @scenario "A model answer still re-fails on values redacted at ingestion" */
    it("hands the model's result to the ingestion augmenter, which re-fails it", async () => {
      const run = await executionOver({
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
      const run = await executionOver();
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
      expect(run.modelCalls()).toHaveLength(1);
      expect(run.langevalsCalls).toEqual([]);
    });
  });
});
