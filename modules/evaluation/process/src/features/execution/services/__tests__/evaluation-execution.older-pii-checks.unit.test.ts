/**
 * PII checks from before they needed a payer, as the evaluation runs them without one.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { PII_CHECK_REFUSAL_TEXTS, PII_CHECKS_PAYER_SINCE } from "@langwatch/data-privacy-contract";
import {
  EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
  safeEvaluatorResult,
} from "@langwatch/evaluation-contract";
import { type EvaluatorApi, piiEntitySwitchesOf } from "@langwatch/evaluator-contract";
import { Temporal } from "@langwatch/time";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { RunEvaluationParams } from "../evaluation-execution.service.ts";
import {
  DATA,
  executionOver,
  PII,
  PROJECT_ID,
  UNPAID,
} from "./evaluation-execution.pii-on-model.fixture.ts";

const START = Temporal.Instant.from(PII_CHECKS_PAYER_SINCE);
const BEFORE = START.subtract({ hours: 1 });
const AFTER = START.add({ hours: 1 });

const detectedPiiBeforePayer: EvaluatorApi["detectedPiiBeforePayer"] = async ({ evaluatorId }) =>
  evaluatorId === "evaluator-older";

const EXISTING_FLAG = "release_pii_checks_existing";
const FREE_PLAN = { paid: false };
const DOORS: readonly { door: string; as: Partial<RunEvaluationParams> }[] = [
  { door: "a direct call", as: {} },
  { door: "the guardrails API", as: { isGuardrail: true } },
  { door: "the gateway", as: { guardrailDirection: "request" } },
];
const SIMPLE_ANSWER = {
  status: "processed",
  score: 2,
  passed: false,
  details: "PII detected: [PHONE_NUMBER], [EMAIL_ADDRESS]",
  cost: { currency: "USD", amount: 0 },
};

/** Only these entities asked for; a switch left out would be on. */
const only = (...asked: string[]) => ({
  ...Object.fromEntries(Object.keys(piiEntitySwitchesOf(undefined)).map((name) => [name, false])),
  ...Object.fromEntries(asked.map((name) => [name, true])),
});

const SEES_ALL = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

type Organization = Parameters<typeof executionOver>[0];

async function check({
  organization,
  as = {},
  text = DATA,
  settings = {},
}: {
  organization: Organization;
  as?: Partial<RunEvaluationParams>;
  text?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}) {
  const run = await executionOver({ detectedPiiBeforePayer, ...organization });
  const answer = run.service.executeForData({
    projectId: PROJECT_ID,
    evaluatorType: PII,
    data: { type: "default", data: text },
    settings,
    ...as,
  });
  return { run, answer };
}

describe.each([
  { payer: "on the free plan", organization: FREE_PLAN },
  { payer: "with a price that is not accepted", organization: UNPAID },
])("given an organization $payer", ({ organization }) => {
  describe.each(DOORS)("when $door checks a text", ({ as }) => {
    /** @scenario "An older PII check without a payer is answered by the simple check" */
    it("answers an evaluator from before the price with the simple check", async () => {
      const { run, answer } = await check({
        organization,
        as: { ...as, evaluatorId: "evaluator-older" },
      });

      await expect(answer).resolves.toMatchObject(SIMPLE_ANSWER);
      expect(run.modelCalls()).toEqual([]);
      expect(run.langevalsCalls).toEqual([]);
      expect(await run.priced()).toEqual([]);
    });

    /** @scenario "An older PII check without a payer is answered by the simple check" */
    it("answers a check without an evaluator where the organization ran some before", async () => {
      const { answer } = await check({
        organization: { ...organization, checkedAt: [BEFORE.toString()] },
        as,
      });

      await expect(answer).resolves.toMatchObject(SIMPLE_ANSWER);
    });

    it("refuses a new evaluator there all the same", async () => {
      const { run, answer } = await check({
        organization: { ...organization, checkedAt: [BEFORE.toString()] },
        as: { ...as, evaluatorId: "evaluator-new" },
      });
      const outcome = await answer.catch((error: unknown) => error);

      expect(outcome).not.toMatchObject({ status: "processed" });
      expect(run.modelCalls()).toEqual([]);
    });
  });

  /** @scenario "An online evaluation without a saved evaluator is dated by itself" */
  it("dates an online evaluation without an evaluator by its own date", async () => {
    const monitorMade = (at: typeof START): Partial<RunEvaluationParams> => ({
      isGuardrail: true,
      monitor: {
        id: "monitor-1",
        isGuardrail: true,
        isThreadLevel: false,
        piiDatedAt: at.epochMilliseconds,
      },
    });

    const older = await check({ organization, as: monitorMade(BEFORE) });
    const later = await check({ organization, as: monitorMade(AFTER) });

    await expect(older.answer).resolves.toMatchObject(SIMPLE_ANSWER);
    await expect(later.answer).resolves.toMatchObject({ status: "skipped" });
  });

  /** @scenario "An older online evaluation that got its evaluator by an edit stays an older one" */
  it("answers one that got a new evaluator later", async () => {
    const { answer } = await check({
      organization,
      as: { evaluatorId: "evaluator-new", piiDatedAt: BEFORE.epochMilliseconds },
    });

    await expect(answer).resolves.toMatchObject(SIMPLE_ANSWER);
  });

  /** @scenario "A new check of an organization an operator named needs a payer all the same" */
  it("answers only the direct call of an organization an operator named", async () => {
    const flags = [...("flags" in organization ? organization.flags : []), EXISTING_FLAG];
    const named: Organization = { ...organization, flags };
    const monitor = {
      id: "monitor-1",
      isGuardrail: false,
      isThreadLevel: false,
      piiDatedAt: AFTER.epochMilliseconds,
    };
    const newChecks: Partial<RunEvaluationParams>[] = [
      { evaluatorId: "evaluator-new" },
      { evaluatorId: "evaluator-new", monitor },
      { monitor },
      { evaluatorId: "evaluator-new", guardrailDirection: "request" },
    ];

    const direct = await check({ organization: named });
    await expect(direct.answer).resolves.toMatchObject(SIMPLE_ANSWER);
    for (const as of newChecks) {
      const { run, answer } = await check({ organization: named, as });
      const outcome = await answer.catch((error: unknown) => error);
      expect(outcome).not.toMatchObject({ status: "processed" });
      expect(run.modelCalls()).toEqual([]);
    }
  });

  /** @scenario "A test or a new score of an older evaluator is answered by the simple check" */
  it("scores a trace again with an evaluator from before the price", async () => {
    const trace: Trace = {
      trace_id: "trace-1",
      project_id: PROJECT_ID,
      metadata: {},
      input: { value: DATA.input },
      output: { value: DATA.output },
      timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
      spans: [],
    };
    const { service } = await executionOver({ detectedPiiBeforePayer, trace, ...organization });
    const input = {
      projectId: PROJECT_ID,
      traceId: "trace-1",
      evaluatorType: PII,
      evaluatorId: "evaluator-older",
      settings: {},
      mappings: null,
    };

    const outcome = await service.rescoreTrace({ input, protections: SEES_ALL });

    expect(outcome).toMatchObject({ status: "processed", passed: false });
  });

  /** @scenario "A check whose age cannot be read is checked, not let through" */
  it("answers with the simple check when the evaluator cannot be read", async () => {
    const { answer } = await check({
      organization: {
        ...organization,
        detectedPiiBeforePayer: async () => {
          throw new Error("the store is down");
        },
      },
      as: { isGuardrail: true, evaluatorId: "evaluator-new" },
    });

    await expect(answer).resolves.toMatchObject(SIMPLE_ANSWER);
  });

  /** @scenario "A check whose age cannot be read is checked, not let through" */
  it("answers with the simple check when the organization's use cannot be read", async () => {
    const run = await executionOver(organization);
    run.privacy.ranPiiChecksBeforePayer = async () => {
      throw new Error("the store is down");
    };

    const result = await run.service.executeForData({
      projectId: PROJECT_ID,
      evaluatorType: PII,
      data: { type: "default", data: DATA },
      isGuardrail: true,
    });

    expect(result).toMatchObject(SIMPLE_ANSWER);
  });

  /** @scenario "The simple check names what it did not look for" */
  it.each([
    {
      asked: "one it knows and one it does not",
      entities: only("email_address", "date_time"),
      result: {
        status: "processed",
        passed: false,
        details: "PII detected: [EMAIL_ADDRESS]. Not checked: DATE_TIME.",
      },
    },
    {
      asked: "only one it does not know",
      entities: only("date_time"),
      result: {
        status: "skipped",
        details: expect.stringContaining(
          "the simple check cannot look for DATE_TIME in this text.",
        ),
      },
    },
  ])("names what was not checked, asked for $asked", async ({ entities, result }) => {
    const { answer } = await check({
      organization,
      as: { evaluatorId: "evaluator-older" },
      settings: { entities },
    });

    await expect(answer).resolves.toMatchObject(result);
  });

  /** @scenario "A guardrail that could not look for anything ends in error" */
  it.each([{ isGuardrail: true }, { guardrailDirection: "request" as const }])(
    "ends in error as a guardrail that could look for nothing, by %o",
    async (as) => {
      const { answer } = await check({
        organization,
        as: { ...as, evaluatorId: "evaluator-older" },
        text: { input: "שלום דוד" },
        settings: { entities: only("person") },
      });

      await expect(answer).resolves.toMatchObject({
        status: "error",
        error_type: "pii_simple_check_cannot_look",
        details: expect.stringContaining(
          "the simple check cannot look for person names in this text.",
        ),
      });
    },
  );

  /** @scenario "A check that could not look for anything says what to change" */
  it.each([
    { to: "upgrade", organization: FREE_PLAN, way: "upgrade to a paid plan for the PII model." },
    {
      to: "accept the price",
      organization: UNPAID,
      way: "have an admin accept the PII model's price.",
    },
    {
      to: "set up the model",
      organization: { selfHosted: true, modelConfigured: false },
      way: "set up the PII model on this server (Enterprise licence).",
    },
  ])("says to $to, or to add another type, uncut", async ({ organization: ofCase, way }) => {
    for (const entities of [only("person"), only("location"), only("person", "location")]) {
      const { answer } = await check({
        organization: ofCase,
        as: { evaluatorId: "evaluator-older", isGuardrail: true },
        text: { input: "שלום דוד" },
        settings: { entities },
      });

      const { details } = safeEvaluatorResult(await answer);
      expect(details?.split("Add a type ")[1]).toBe(`such as email addresses, or ${way}`);
    }
  });

  /** @scenario "What the simple check found counts, also when it could not look everywhere" */
  it.each([{}, { isGuardrail: true }])("does not pass a name it found, as %o", async (as) => {
    const { answer } = await check({
      organization,
      as: { ...as, evaluatorId: "evaluator-older" },
      text: { input: "My name is John Smith של" },
      settings: { entities: only("person") },
    });

    await expect(answer).resolves.toMatchObject({
      status: "processed",
      passed: false,
      details: "PII detected: [PERSON]. Not checked: person names.",
    });
  });
});

describe("given a PII evaluator from before the price", () => {
  const as = { evaluatorId: "evaluator-older", isGuardrail: true };

  /** @scenario "Paying and the monthly maximum are not changed by a check's age" */
  it("is answered by the model when the organization pays", async () => {
    const { run, answer } = await check({ organization: { accepted: true }, as });

    await expect(answer).resolves.toMatchObject({ status: "processed", score: 2 });
    expect(run.modelCalls()).toHaveLength(1);
  });

  /** @scenario "Paying and the monthly maximum are not changed by a check's age" */
  it("is skipped at the monthly maximum", async () => {
    const { answer } = await check({ organization: { accepted: true, checksUsedUsd: 100 }, as });

    await expect(answer).resolves.toMatchObject({
      status: "skipped",
      reason: EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
      details: PII_CHECK_REFUSAL_TEXTS.monthly_maximum_reached,
    });
  });

  /** @scenario "Paying and the monthly maximum are not changed by a check's age" */
  it("ends in error when the model fails", async () => {
    const { answer } = await check({ organization: { failures: ["refused", "refused"] }, as });

    await expect(answer).resolves.toMatchObject({ status: "error" });
  });

  /** @scenario "Paying and the monthly maximum are not changed by a check's age" */
  it("is skipped on a server that has the model and no licence", async () => {
    const { answer } = await check({ organization: { selfHosted: true, paid: false }, as });

    await expect(answer).resolves.toMatchObject({
      status: "skipped",
      details: "PII detection needs an Enterprise licence.",
    });
  });
});
