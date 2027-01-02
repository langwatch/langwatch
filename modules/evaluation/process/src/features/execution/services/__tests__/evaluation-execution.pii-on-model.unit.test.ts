/**
 * The PII evaluator and guardrail on the PII model, as the evaluation runs them: the model's
 * answer shaped as the Presidio evaluator's result, its failure as an error, never langevals.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { PII_CHECK_REFUSAL_TEXTS } from "@langwatch/data-privacy-contract";
import { dataPrivacyOverMemory } from "@langwatch/data-privacy-process/testing";
import {
  EVALUATION_PII_MODEL_MISSING_SKIP_REASON,
  EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
} from "@langwatch/evaluation-contract";
import type {
  EvaluatorApi,
  EvaluatorResultAugmentationInput,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { UNJUDGED_SKIP_REASONS } from "../../../../rules/evaluation-backfill.rules.ts";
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
    isSaas: true,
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
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    comparisons: createApiFixture(),
    privacy,
    media: judgeFiles(),
  };
  const service = EvaluationExecutionService.create(deps);
  const usage = () => privacy.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });
  return { service, modelCalls, priced, langevalsCalls, augmented, usage };
}

/** LangWatch pays for its traces only, and its PII checks need a payer. */
const UNPAID = { freeListed: true, flags: ["release_pii_checks_need_payer"] };

const DATA = { input: "call me +31612345678", output: "or mail ana@example.com" };

describe("given the PII evaluator on the PII model", () => {
  describe("when an online evaluation runs it", () => {
    /** @scenario "A judge call's spend row names the online evaluation it was made for" */
    it("names the evaluation on the call's priced spend", async () => {
      const onlineEvaluation = { id: "monitor-1", name: "Tone of voice" };
      const run = await executionOver();

      await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
        idempotencyKey: "evaluation-1",
        onlineEvaluation,
      });

      expect(await run.priced()).toEqual([expect.objectContaining({ onlineEvaluation })]);
    });
  });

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
            "ar_cuit",
            "br_pis",
            "ca_sin",
            "cl_rut",
            "mx_curp",
            "mx_rfc",
            "es_nif",
            "es_nie",
            "pt_cc",
            "fr_nir",
            "fr_nif",
            "nl_bsn",
            "be_nrn",
            "pl_pesel",
            "pl_nip",
            "se_personnummer",
            "no_fnr",
            "fi_personal_identity_code",
            "is_kennitala",
            "ee_lt_personal_code",
            "lv_personal_code",
            "cz_sk_birth_number",
            "ro_cnp",
            "si_emso",
            "rs_jmbg",
            "it_fiscal_code",
            "ie_pps",
            "uk_nino",
            "ch_ahv",
            "cn_ric",
            "hk_hkid",
            "tw_national_id",
            "jp_my_number",
            "kr_rrn",
            "my_nric",
            "th_tnin",
            "pk_cnic",
            "lk_nic",
            "tr_tckn",
            "ae_emirates_id",
            "za_id",
            "ru_snils",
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
    it("carries a cost of 0 self-hosted", async () => {
      const run = await executionOver({ selfHosted: true });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
      });

      expect(result).toMatchObject({ cost: { currency: "USD", amount: 0 } });
    });
  });

  /** The entity switches the evaluator editor saved before the CPF switch existed. */
  const OLD_SAVED_ENTITIES = {
    credit_card: true,
    crypto: true,
    email_address: true,
    iban_code: true,
    ip_address: true,
    location: false,
    person: false,
    phone_number: true,
    medical_license: true,
    us_bank_number: false,
    us_driver_license: false,
    us_itin: false,
    us_passport: false,
    us_ssn: false,
    uk_nhs: false,
    sg_nric_fin: false,
    au_abn: false,
    au_acn: false,
    au_tfn: false,
    au_medicare: false,
    in_pan: false,
    in_aadhaar: false,
    in_vehicle_registration: false,
    in_voter: false,
    in_passport: false,
  };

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

    /** @scenario "A check saved before the CPF switch existed finds Aadhaar numbers and CPFs" */
    it("reads an old check's Aadhaar switch as on when it has no CPF switch", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: { entities: OLD_SAVED_ENTITIES, min_threshold: 0.5 },
      });

      expect(result).toMatchObject({
        score: 2,
        passed: false,
        details: "PII detected: [IN_AADHAAR] (likelihood: 1), [BR_CPF] (likelihood: 1)",
      });
    });

    /** @scenario "A check saved with the CPF switch keeps its own Aadhaar choice" */
    it("keeps an Aadhaar switch off that was saved beside a CPF switch", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: { entities: { ...OLD_SAVED_ENTITIES, br_cpf: true } },
      });

      expect(result).toMatchObject({
        score: 1,
        passed: false,
        details: "PII detected: [BR_CPF] (likelihood: 1)",
      });
    });
  });

  describe("when the text holds national ID numbers of other countries", () => {
    const IDS = { input: "DNI 69631780Q", output: "NINO SX 08 50 75 D" };

    /** @scenario "A saved check finds national ID numbers it never named" */
    it("finds both on a check saved before they had switches", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: { entities: OLD_SAVED_ENTITIES, min_threshold: 0.5 },
      });

      expect(result).toMatchObject({
        score: 2,
        passed: false,
        details: "PII detected: [ES_NIF] (likelihood: 1), [UK_NINO] (likelihood: 1)",
      });
    });

    /** @scenario "A saved check that turned one national ID off keeps it off" */
    it("keeps a national ID the check turned off out of its findings", async () => {
      const run = await executionOver();

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: IDS },
        settings: { entities: { ...OLD_SAVED_ENTITIES, br_cpf: true, es_nif: false } },
      });

      expect(result).toMatchObject({
        score: 1,
        details: "PII detected: [UK_NINO] (likelihood: 1)",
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

  describe.each([
    { licence: "with the licence", paid: true },
    { licence: "without a licence", paid: false },
  ])("when the self-hosted server has no PII model, $licence", ({ paid }) => {
    const NO_MODEL = { selfHosted: true, modelConfigured: false, paid };
    const SKIPPED = {
      status: "skipped",
      reason: EVALUATION_PII_MODEL_MISSING_SKIP_REASON,
      details: "PII detection did not check this text: the PII model is not set up on this server.",
    };

    /** @scenario "An online PII evaluation on a deployment without the model is skipped, not failed" */
    it("skips an online evaluation with the reason, and leaves its trace to a backfill", async () => {
      const run = await executionOver(NO_MODEL);

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
        onlineEvaluation: { id: "monitor-1", name: "No PII" },
      });

      expect(result).toEqual(SKIPPED);
      expect(UNJUDGED_SKIP_REASONS).toContain(SKIPPED.reason);
      expect(run.langevalsCalls).toEqual([]);
    });

    /** @scenario "A PII guardrail on a deployment without the model lets text through" */
    it.each([
      { door: "the guardrails API", as: { isGuardrail: true } },
      { door: "the gateway", as: { guardrailDirection: "request" as const } },
    ])("skips a guardrail called through $door, never an error", async ({ as }) => {
      const run = await executionOver(NO_MODEL);

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
        ...as,
      });

      expect(result).toEqual(SKIPPED);
    });
  });

  describe("when the check has no payer", () => {
    /** @scenario "A check with no payer is skipped with the reason" */
    it("skips it with how to turn it on, never an error and never a pass", async () => {
      const run = await executionOver(UNPAID);

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
      });

      expect(result).toEqual({
        status: "skipped",
        details: PII_CHECK_REFUSAL_TEXTS.price_not_accepted,
        reason: "pii_price_not_accepted",
      });
      expect(run.modelCalls()).toEqual([]);
      expect(run.langevalsCalls).toEqual([]);
    });

    /** @scenario "A guardrail check with no payer is a skip, counted as a guardrail" */
    it("hands the guardrail a skip, which allows the traffic", async () => {
      const run = await executionOver(UNPAID);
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

      expect(outcome).toMatchObject({ result: { status: "skipped" } });
      const usage = await run.usage();
      expect(usage).toMatchObject([{ use: "guardrail", outcome: "price_not_accepted" }]);
    });

    /** @scenario "A check with no payer stays skipped on text that was already redacted" */
    it("keeps the skip where the augmenter would re-fail an already redacted text", async () => {
      const run = await executionOver({
        ...UNPAID,
        augment: () => ({ status: "processed", score: 1, passed: false }),
      });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: { input: "hi [PERSON_1]" } },
        settings: {},
      });

      expect(result).toEqual({
        status: "skipped",
        details: PII_CHECK_REFUSAL_TEXTS.price_not_accepted,
        reason: "pii_price_not_accepted",
      });
      expect(run.augmented).toEqual([]);
    });
  });

  describe("when the organization's checks reached their monthly maximum", () => {
    /** @scenario "A paused guardrail lets the text pass, marked as not checked" */
    it("skips the guardrail with its reason and says the text was not checked", async () => {
      const run = await executionOver({ accepted: true, checksUsedUsd: 100 });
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
        result: {
          status: "skipped",
          reason: EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
          details: PII_CHECK_REFUSAL_TEXTS.monthly_maximum_reached,
        },
      });
      expect(run.modelCalls()).toEqual([]);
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

    /** @scenario "A PII guardrail that is not paid for lets text through" */
    it.each([
      { door: "the guardrails API", as: { isGuardrail: true } },
      { door: "the gateway", as: { guardrailDirection: "request" as const } },
    ])("skips a guardrail called through $door, with the reason", async ({ as }) => {
      const run = await executionOver({ paid: false });

      const result = await run.service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: PII,
        data: { type: "default", data: DATA },
        settings: {},
        ...as,
      });

      expect(result).toEqual({
        status: "skipped",
        details: "PII detection needs a paid plan.",
        reason: "pii_model_plan_required",
      });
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
