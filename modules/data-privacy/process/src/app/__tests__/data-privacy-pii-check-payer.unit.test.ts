/**
 * @vitest-environment node
 * Who a PII evaluator, guardrail or /v1/pii call runs for, through the whole module.
 * Spec: modules/data-privacy/specs/pii-checks-need-a-payer.feature
 */
import { PII_CHECK_REFUSAL_TEXTS } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";
import {
  PII_CHECKS_NEED_PAYER_FLAG,
  PII_CHECKS_UNPAID_FLAG,
  PII_REDACTION_MODEL_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";

const TEXT = "Reach me at ana@example.com any weekday.";
const GUARDED_TEXT = "Mail me on bob@example.com before lunch.";
const ORGANIZATION = { organizationId: "organization-1" };
const PROJECT = { projectId: "project-1" };
const CHECK = { ...PROJECT, text: TEXT, entities: ["email_address"], minThreshold: 0.5 };
const CALL = { ...ORGANIZATION, ...PROJECT, text: TEXT };

/** The flags of an organization whose checks need a payer. */
const NEEDS_PAYER = [PII_CHECKS_NEED_PAYER_FLAG, PII_REDACTION_MODEL_FLAG];

type Organization = Awaited<ReturnType<typeof dataPrivacyOverMemory>>;

const usageOf = (org: Organization) =>
  org.app.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });

/** The use, outcome, batches and characters of every tallied row. */
const countsOf = async (org: Organization) =>
  (await usageOf(org)).map(({ use, outcome, batches, characters }) => ({
    use,
    outcome,
    batches,
    characters,
  }));

describe("given an organization whose traces LangWatch pays for, asked for a payer", () => {
  describe.each([
    { plan: "a paid plan", paid: true, reason: "price_not_accepted" },
    { plan: "the free plan", paid: false, reason: "plan_required" },
  ])("when it runs a PII evaluator and a guardrail on $plan", ({ paid, reason }) => {
    /** @scenario "A financed organization's evaluator and guardrail do not run" */
    it("answers that the check has no payer, calls no model and prices nothing", async () => {
      const org = await dataPrivacyOverMemory({ freeListed: true, paid, flags: NEEDS_PAYER });

      const refused = { kind: "not_paid", reason };
      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(refused);
      await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true })).resolves.toEqual(
        refused,
      );

      await expect(org.app.getPiiEvaluationAccess(PROJECT)).resolves.toEqual(refused);
      expect(org.modelCalls()).toEqual([]);
      await expect(org.priced()).resolves.toEqual([]);
    });
  });

  describe("when it calls /v1/pii", () => {
    /** @scenario "A financed organization's API call answers 402 with the same text" */
    it("answers a handled 402 with the evaluator's reason, whatever it accepted before", async () => {
      const org = await dataPrivacyOverMemory({
        freeListed: true,
        accepted: true,
        flags: NEEDS_PAYER,
      });

      await expect(org.app.detectPii({ ...CALL, requestKey: "1" })).rejects.toMatchObject({
        code: "pii_checks_not_paid",
        httpStatus: 402,
        message: PII_CHECK_REFUSAL_TEXTS.price_not_accepted,
        meta: { reason: "price_not_accepted" },
      });
      expect(org.modelCalls()).toEqual([]);
      await expect(org.priced()).resolves.toEqual([]);
    });
  });

  describe("when an admin accepts the price", () => {
    /** @scenario "After an admin accepts the price every PII check runs and is billed" */
    it("runs the evaluator, the guardrail and the API call, each at its price", async () => {
      const org = await dataPrivacyOverMemory({ freeListed: true, flags: NEEDS_PAYER });

      await org.app.acceptPiiRedactionModel({ ...ORGANIZATION, userId: "user-admin" });
      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true });
      await org.app.detectPii({ ...CALL, requestKey: "1" });

      expect((await org.priced()).map((fact) => fact.priceNanoUsd)).toEqual([
        20_000, 20_000, 20_000,
      ]);
    });
  });

  describe("when an admin accepts the price on the free plan", () => {
    /** @scenario "Accepting the price on a free plan leaves its checks skipped" */
    it("still skips the guardrail, saying it needs a paid plan, and bills the API call", async () => {
      const org = await dataPrivacyOverMemory({
        freeListed: true,
        paid: false,
        flags: NEEDS_PAYER,
      });
      await org.app.acceptPiiRedactionModel({ ...ORGANIZATION, userId: "user-admin" });

      const refused = { kind: "not_paid", reason: "plan_required" };
      await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true })).resolves.toEqual(
        refused,
      );
      await expect(org.app.getPiiEvaluationAccess(PROJECT)).resolves.toEqual(refused);
      expect(org.modelCalls()).toEqual([]);

      await org.app.detectPii({ ...CALL, requestKey: "1" });
      expect((await org.priced()).map((fact) => fact.priceNanoUsd)).toEqual([20_000]);
    });
  });

  describe("when its plan cannot be read", () => {
    /** @scenario "A financed organization's check is skipped when its plan cannot be read" */
    it("skips the guardrail as unpaid instead of failing it", async () => {
      const org = await dataPrivacyOverMemory({
        freeListed: true,
        flags: NEEDS_PAYER,
        planRead: () => Promise.reject(new Error("the plan store is down")),
      });

      await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true })).resolves.toEqual({
        kind: "not_paid",
        reason: "price_not_accepted",
      });
      expect(org.modelCalls()).toEqual([]);
    });
  });

  describe("when staff keep it free for good", () => {
    /** @scenario "An organization kept free is paid for its traces only" */
    it("still runs no evaluator and no API call", async () => {
      const org = await dataPrivacyOverMemory({
        freeListed: true,
        accepted: true,
        flags: NEEDS_PAYER,
      });
      await org.app.setPiiModelKeptFree({ ...ORGANIZATION, keptFree: true });

      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "not_paid" });
      await expect(org.app.detectPii({ ...CALL, requestKey: "1" })).rejects.toMatchObject({
        code: "pii_checks_not_paid",
      });
    });
  });
});

describe("given an organization LangWatch pays for that no flag asks for a payer", () => {
  /** @scenario "Without the release flag a financed organization's checks keep running" */
  it.each([
    { plan: "a paid plan", paid: true, keptFree: false },
    { plan: "the free plan", paid: false, keptFree: false },
    { plan: "a paid plan, kept free by staff", paid: true, keptFree: true },
  ])("runs the evaluator and the guardrail free on $plan", async ({ paid, keptFree }) => {
    const org = await dataPrivacyOverMemory({ freeListed: true, paid });
    await org.app.setPiiModelKeptFree({ ...ORGANIZATION, keptFree });

    const answered = { kind: "answered", priceUsd: 0 };
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject(answered);
    await expect(
      org.app.evaluatePiiOnModel({ ...CHECK, text: GUARDED_TEXT, guardrail: true }),
    ).resolves.toMatchObject(answered);

    await expect(org.app.getPiiEvaluationAccess(PROJECT)).resolves.toEqual({ kind: "available" });
    expect((await org.priced()).map((fact) => fact.priceNanoUsd)).toEqual([0, 0]);
  });

  /** @scenario "Without the release flag a financed organization's API calls keep running" */
  it("answers /v1/pii free once the price is accepted, as before", async () => {
    const org = await dataPrivacyOverMemory({
      freeListed: true,
      accepted: true,
      flags: [PII_REDACTION_MODEL_FLAG],
    });

    await expect(org.app.detectPii({ ...CALL, requestKey: "1" })).resolves.toMatchObject({
      usage: { characters: 40, costUsd: 0 },
    });
    expect((await org.priced())[0]).toMatchObject({ priceNanoUsd: 0 });
  });

  /** @scenario "Without the release flag a financed organization's API calls keep running" */
  it("answers /v1/pii with 403 where the price was never accepted, as before", async () => {
    const org = await dataPrivacyOverMemory({
      freeListed: true,
      flags: [PII_REDACTION_MODEL_FLAG],
    });

    await expect(org.app.detectPii({ ...CALL, requestKey: "1" })).rejects.toMatchObject({
      code: "pii_price_not_accepted",
      httpStatus: 403,
    });
  });
});

describe("given an organization LangWatch does not pay for", () => {
  describe("when no release flag asks for a payer", () => {
    /** @scenario "Without the release flag nothing changes for other organizations" */
    it("runs its evaluator priced, with no acceptance and no bill asked for", async () => {
      const org = await dataPrivacyOverMemory({ chargeability: async () => "not_chargeable" });

      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });

      expect((await org.priced())[0]).toMatchObject({ priceNanoUsd: 20_000 });
    });
  });

  describe("when the release flag asks for a payer", () => {
    const flags = NEEDS_PAYER;

    /** @scenario "With the release flag a check needs an accepted price that can be charged" */
    it.each([
      { name: "no accepted price", accepted: false, reason: "price_not_accepted" },
      { name: "no bill for it", accepted: true, reason: "not_chargeable" },
    ])("refuses the evaluator with $name", async ({ accepted, reason }) => {
      const org = await dataPrivacyOverMemory({
        flags,
        accepted,
        chargeability: async () => "not_chargeable",
      });

      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual({
        kind: "not_paid",
        reason,
      });
      expect(org.modelCalls()).toEqual([]);
    });

    /** @scenario "With the release flag a check needs an accepted price that can be charged" */
    it.each([
      { name: "no accepted price", accepted: false, reason: "price_not_accepted" },
      { name: "no bill for it", accepted: true, reason: "not_chargeable" },
    ])("refuses the API call with $name with 402, and counts it", async ({ accepted, reason }) => {
      const org = await dataPrivacyOverMemory({
        flags,
        accepted,
        chargeability: async () => "not_chargeable",
      });

      await expect(org.app.redactPii({ ...CALL, requestKey: "1" })).rejects.toMatchObject({
        code: "pii_checks_not_paid",
        httpStatus: 402,
        meta: { reason },
      });
      await expect(countsOf(org)).resolves.toEqual([
        { use: "gateway", outcome: reason, batches: 1, characters: 40 },
      ]);
    });

    /** @scenario "With the release flag a check needs an accepted price that can be charged" */
    it("runs the check of an accepted price that can be charged", async () => {
      const org = await dataPrivacyOverMemory({ flags, accepted: true });

      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
    });

    /** @scenario "A check runs when its bill could not be read" */
    it("runs the check when billing cannot be read", async () => {
      const org = await dataPrivacyOverMemory({
        flags,
        accepted: true,
        chargeability: () => Promise.reject(new Error("billing is down")),
      });

      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
    });

    /** @scenario "A free plan is still told to upgrade" */
    it("refuses the free plan by plan", async () => {
      const org = await dataPrivacyOverMemory({ flags, paid: false });

      await expect(org.app.evaluatePiiOnModel(CHECK)).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
    });
  });

  /** @scenario "Self-hosted checks never look for a payer" */
  it("reads no flag, price or bill self-hosted", async () => {
    const org = await dataPrivacyOverMemory({
      selfHosted: true,
      freeListed: true,
      flags: [PII_CHECKS_NEED_PAYER_FLAG],
      chargeability: async () => "not_chargeable",
    });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({
      kind: "answered",
      priceUsd: 0,
    });
    expect(org.flagReads).toEqual([]);
  });
});

describe("given an organization an operator lets run unpaid", () => {
  /** @scenario "An operator can let an organization run its checks unpaid" */
  it.each([
    { name: "LangWatch pays for its traces", freeListed: true, priceNanoUsd: 0 },
    { name: "the release flag asks for a payer", freeListed: false, priceNanoUsd: 20_000 },
  ])("runs the evaluator where $name", async ({ freeListed, priceNanoUsd }) => {
    const org = await dataPrivacyOverMemory({
      freeListed,
      flags: [PII_CHECKS_NEED_PAYER_FLAG, PII_CHECKS_UNPAID_FLAG],
    });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });

    expect((await org.priced())[0]).toMatchObject({ priceNanoUsd });
  });
});

describe("given an organization LangWatch pays for that an operator lets run unpaid", () => {
  /** @scenario "An operator's exemption covers the API call too" */
  it("answers /v1/pii at price zero with no accepted price", async () => {
    const org = await dataPrivacyOverMemory({
      freeListed: true,
      flags: [PII_REDACTION_MODEL_FLAG, PII_CHECKS_UNPAID_FLAG],
    });

    await expect(org.app.detectPii({ ...CALL, requestKey: "1" })).resolves.toMatchObject({
      usage: { characters: 40, costUsd: 0 },
    });
    expect((await org.priced())[0]).toMatchObject({ priceNanoUsd: 0 });
  });
});

describe("given the usage staff read", () => {
  /** @scenario "Evaluators, guardrails and API calls are counted apart" */
  it("counts each use on its own row with its characters, refused ones by reason", async () => {
    const paying = await dataPrivacyOverMemory({
      accepted: true,
      flags: [PII_REDACTION_MODEL_FLAG],
    });
    await paying.app.evaluatePiiOnModel(CHECK);
    await paying.app.evaluatePiiOnModel({ ...CHECK, text: GUARDED_TEXT, guardrail: true });
    await paying.app.detectPii({ ...CALL, requestKey: "1" });
    const financed = await dataPrivacyOverMemory({ freeListed: true, flags: NEEDS_PAYER });
    await financed.app.evaluatePiiOnModel({ ...CHECK, guardrail: true });
    await financed.app.detectPii({ ...CALL, requestKey: "2" }).catch(() => undefined);

    const row = { batches: 1, characters: 40 };
    await expect(countsOf(paying)).resolves.toEqual([
      { use: "evaluator", outcome: "ok", ...row },
      { use: "gateway", outcome: "ok", ...row },
      { use: "guardrail", outcome: "ok", ...row },
    ]);
    await expect(countsOf(financed)).resolves.toEqual([
      { use: "gateway", outcome: "price_not_accepted", ...row },
      { use: "guardrail", outcome: "price_not_accepted", ...row },
    ]);
  });
});
