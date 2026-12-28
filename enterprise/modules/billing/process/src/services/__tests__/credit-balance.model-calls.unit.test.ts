// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Prepaid credits paying for API calls to LangWatch models: who pays, and one balance shared with
 * Strict checks (ADR-252 decisions 1 and 2).
 * @see enterprise/modules/billing/specs/model-credits.feature
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { LANGWATCH_MODELS_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  creditsWorld,
  DOLLAR_NANO_USD,
  NOT_USAGE_BILLED,
  USAGE_BILLED,
} from "./credit-balance.fixture.ts";

const NOW_MS = Date.UTC(2026, 2, 15, 12);
const DAY_MS = 86_400_000;
const ORG = { organizationId: "org_1" };

function modelCall(
  world: ReturnType<typeof creditsWorld>,
  { requestId, atMs, usd }: { requestId: string; atMs: number; usd: number },
) {
  world.spend({ requestId, atMs, usd, requestType: LANGWATCH_MODELS_REQUEST_TYPE });
}

describe("a purchase and the Strict checks it pays", () => {
  describe("given $5 bought while only release_model_credits was on, then $1 of Strict", () => {
    /** @scenario "Any credit bought pays for Strict checks and model calls alike" */
    it("leaves $4 for Strict routing, model calls and the Credits box alike", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, acceptedAtMs: Date.UTC(2025, 0, 1) });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "s1", atMs: NOW_MS - DAY_MS, usd: 1 });

      const modelCalls = await world.credits.getModelCallPayer(ORG);
      const strict = await world.credits.getCreditPayer(ORG);
      const box = await world.credits.summary({ ...ORG, available: true });

      expect(modelCalls.balanceNanoUsd).toBe(4 * DOLLAR_NANO_USD);
      expect(strict).toEqual({ payer: "credits", balanceNanoUsd: 4 * DOLLAR_NANO_USD });
      expect(box).toMatchObject({ balanceUsd: 4, payer: "credits" });
    });
  });
});

describe("Strict checks and model calls in one month, credits running out", () => {
  const JANUARY = { fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2026, 1, 1) };
  const at = (dayOfJanuary: number) => Date.UTC(2026, 0, dayOfJanuary, 12);

  /** @scenario "Strict checks and model calls are paid in the order they happened" */
  it("keeps paying the Strict checks a later model call came after", async () => {
    const world = creditsWorld({ nowMs: at(5), acceptedAtMs: Date.UTC(2025, 0, 1) });
    await world.buy({ usd: 10, atMs: Date.UTC(2026, 0, 1) });
    await world.buy({ usd: 10, atMs: Date.UTC(2026, 0, 2) });
    modelCall(world, { requestId: "m-jan-3", atMs: at(3), usd: 1 });
    world.spend({ requestId: "s-jan-4", atMs: at(4), usd: 9 });
    const strictPaid = async () => {
      const read = await world.credits.findCreditSpendInWindow({
        ...ORG,
        ...JANUARY,
        requestType: PII_REDACTION_REQUEST_TYPE,
      });
      return read.outcome === "allocated" ? read.creditPaidNanoUsd : 0;
    };
    const onTheFifth = await strictPaid();

    modelCall(world, { requestId: "m-jan-10", atMs: at(10), usd: 15 });
    world.state.nowMs = JANUARY.toMs;
    const modelCalls = await world.credits.findCreditSpendInWindow({
      ...ORG,
      ...JANUARY,
      requestType: LANGWATCH_MODELS_REQUEST_TYPE,
    });

    expect(onTheFifth).toBe(9 * DOLLAR_NANO_USD);
    expect(await strictPaid()).toBe(9 * DOLLAR_NANO_USD);
    expect(modelCalls).toEqual({
      outcome: "allocated",
      billableNanoUsd: 16 * DOLLAR_NANO_USD,
      creditPaidNanoUsd: 11 * DOLLAR_NANO_USD,
    });
  });
});

describe("credit counted by one month's report", () => {
  /** @scenario "A later month never takes again the credit an earlier month counted" */
  it("is never taken again when a later month reads the same stretch", async () => {
    const december = { fromMs: Date.UTC(2025, 11, 1), toMs: Date.UTC(2026, 0, 1) };
    const january = { fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2026, 1, 1) };
    const world = creditsWorld({ nowMs: january.fromMs, acceptedAtMs: Date.UTC(2025, 0, 1) });
    await world.buy({ usd: 10, atMs: december.fromMs });
    modelCall(world, { requestId: "m-dec", atMs: Date.UTC(2025, 11, 2), usd: 1 });
    world.spend({ requestId: "s-dec", atMs: Date.UTC(2025, 11, 20), usd: 6 });
    const paidIn = async ({
      window,
      requestType,
    }: {
      window: { fromMs: number; toMs: number };
      requestType: typeof PII_REDACTION_REQUEST_TYPE | typeof LANGWATCH_MODELS_REQUEST_TYPE;
    }) => {
      const read = await world.credits.findCreditSpendInWindow({ ...ORG, ...window, requestType });
      return read.outcome === "allocated" ? read.creditPaidNanoUsd : 0;
    };
    const decemberPaid =
      (await paidIn({ window: december, requestType: LANGWATCH_MODELS_REQUEST_TYPE })) +
      (await paidIn({ window: december, requestType: PII_REDACTION_REQUEST_TYPE }));

    modelCall(world, { requestId: "m-jan", atMs: Date.UTC(2026, 0, 21), usd: 5 });
    world.state.nowMs = january.toMs;
    const januaryPaid = await paidIn({
      window: january,
      requestType: LANGWATCH_MODELS_REQUEST_TYPE,
    });

    expect(decemberPaid).toBe(7 * DOLLAR_NANO_USD);
    expect(januaryPaid).toBe(3 * DOLLAR_NANO_USD);
  });
});

describe("CreditBalanceService.getModelCallPayer", () => {
  describe("given $10 bought and $4 of model calls after it", () => {
    /** @scenario "An organisation with credits left pays from credits" */
    it("answers credits with $6 left", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      modelCall(world, { requestId: "m1", atMs: NOW_MS - DAY_MS, usd: 4 });

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 6 * DOLLAR_NANO_USD,
        hasPurchased: true,
      });
    });
  });

  describe("given a usage-billed organisation with no credits and no PII price line", () => {
    /** @scenario "A usage-billed organisation at $0 goes on to the monthly bill" */
    it("answers the monthly bill, never asking for a price line", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });
      world.state.piiLine = { carried: false };
      world.state.piiLineFails = true;

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer: "monthly_bill",
        balanceNanoUsd: 0,
        hasPurchased: false,
      });
    });
  });

  describe("given a free organisation with no purchase", () => {
    /** @scenario "An organisation that never bought credits has nobody paying" */
    it("answers none and that it never bought", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer: "none",
        balanceNanoUsd: 0,
        hasPurchased: false,
      });
    });
  });

  describe("given a free organisation that spent all of its $10", () => {
    /** @scenario "An organisation whose credits are spent has nobody paying" */
    it("answers none and that it has bought before", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      modelCall(world, { requestId: "m1", atMs: NOW_MS - DAY_MS, usd: 10 });

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer: "none",
        balanceNanoUsd: 0,
        hasPurchased: true,
      });
    });
  });

  describe("given a free organisation whose balance cannot be read", () => {
    /** @scenario "A balance that cannot be read is never free" */
    it("answers unknown with no balance", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });
      await world.buy({ usd: 5, atMs: NOW_MS - 2 * DAY_MS });
      world.state.ledgerFails = true;

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer: "unknown",
        balanceNanoUsd: null,
        hasPurchased: true,
      });
    });
  });

  describe("given an organisation whose credit purchases cannot be read", () => {
    /** @scenario "A purchases read that fails follows the failed balance rule" */
    it.each([
      { kind: "usage-billed", lookup: USAGE_BILLED, payer: "monthly_bill" },
      { kind: "free", lookup: NOT_USAGE_BILLED, payer: "unknown" },
    ])("answers $payer for a $kind organisation, never throwing", async ({ lookup, payer }) => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup });
      await world.buy({ usd: 5, atMs: NOW_MS - 2 * DAY_MS });
      world.state.purchasesFails = true;

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toEqual({
        payer,
        balanceNanoUsd: null,
        hasPurchased: false,
      });
    });
  });
});

describe("one balance for Strict checks and model calls", () => {
  describe("given $10 bought and model calls priced at $0.75 after it", () => {
    /** @scenario "The balance falls by the priced spend of model calls" */
    it("reads $9.25 on the Credits box and as the Strict payer's balance", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      modelCall(world, { requestId: "m1", atMs: NOW_MS - 2 * DAY_MS, usd: 0.5 });
      modelCall(world, { requestId: "m2", atMs: NOW_MS - DAY_MS, usd: 0.25 });

      await expect(world.credits.summary({ ...ORG, available: true })).resolves.toMatchObject({
        balanceUsd: 9.25,
        spentFromCreditsThisMonthUsd: 0.75,
      });
      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 9.25 * DOLLAR_NANO_USD,
      });
    });
  });

  describe("given $10 bought, $6 of Strict and then $6 of model calls", () => {
    /** @scenario "Strict checks and model calls draw the same balance, oldest spend first" */
    it("is at $0, with $6 of Strict and $4 of model calls credit-paid", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, acceptedAtMs: NOW_MS - 10 * DAY_MS });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "strict", atMs: NOW_MS - 3 * DAY_MS, usd: 6 });
      modelCall(world, { requestId: "m1", atMs: NOW_MS - 2 * DAY_MS, usd: 6 });
      const window = { ...ORG, fromMs: NOW_MS - 10 * DAY_MS, toMs: NOW_MS };

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toMatchObject({
        payer: "none",
        balanceNanoUsd: 0,
      });
      await expect(
        world.credits.findCreditSpendInWindow({
          ...window,
          requestType: PII_REDACTION_REQUEST_TYPE,
        }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 6 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: 6 * DOLLAR_NANO_USD,
      });
      await expect(
        world.credits.findCreditSpendInWindow({
          ...window,
          requestType: LANGWATCH_MODELS_REQUEST_TYPE,
        }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 6 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: 4 * DOLLAR_NANO_USD,
      });
    });
  });

  describe("given $10 bought by an organisation that never accepted the Strict price", () => {
    /** @scenario "Model calls need no Strict acceptance to draw credits" */
    it("still draws $2 of model calls from the balance", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, acceptedAtMs: null });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "strict-before-acceptance", atMs: NOW_MS - 2 * DAY_MS, usd: 1 });
      modelCall(world, { requestId: "m1", atMs: NOW_MS - DAY_MS, usd: 2 });

      await expect(world.credits.getModelCallPayer(ORG)).resolves.toMatchObject({
        payer: "credits",
        balanceNanoUsd: 8 * DOLLAR_NANO_USD,
      });
    });
  });
});
