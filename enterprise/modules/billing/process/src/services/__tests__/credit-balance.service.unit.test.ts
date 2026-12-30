// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The credits service: balance, payer and the Credits box, read from purchases and the billable
 * spend rows (ADR-250 decisions 2, 3, 4 and 8).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { PII_REDACTION_REQUEST_TYPE as PII } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { LANGWATCH_MODELS_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  allocateCredits,
  creditAllocationPurchaseOf,
  creditBalanceNanoUsdAt,
  creditSpendInWindow,
} from "../../rules/credit-allocation.rules.ts";
import {
  creditsWorld,
  DOLLAR_NANO_USD,
  instantOf,
  NOT_USAGE_BILLED,
  USAGE_BILLED,
} from "./credit-balance.fixture.ts";

const NOW_MS = Date.UTC(2026, 2, 15, 12);
const DAY_MS = 86_400_000;
const ORG = { organizationId: "org_1" };

describe("CreditBalanceService", () => {
  describe("given an organisation with no purchases", () => {
    /** @scenario "An organisation that never bought credits reads no spend rows" */
    it.each([
      { billing: "usage billed", lookup: USAGE_BILLED, payer: "monthly_bill" },
      { billing: "not usage billed", lookup: NOT_USAGE_BILLED, payer: "none" },
    ])("answers $payer when $billing and reads no spend row", async ({ lookup, payer }) => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup });
      world.spend({ requestId: "r1", atMs: NOW_MS - DAY_MS, usd: 3 });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer,
        balanceNanoUsd: 0,
      });
      await expect(
        world.credits.findCreditSpendInWindow({
          ...ORG,
          requestType: PII,
          fromMs: 0,
          toMs: NOW_MS,
        }),
      ).resolves.toEqual({ outcome: "no_credits" });
      await world.credits.summary({ ...ORG, available: true });
      expect(world.rowReads).toEqual([]);
    });
  });

  describe("given $5 of credits and a balance read that fails", () => {
    /** @scenario "A failed balance read is never free" */
    it.each([
      { billing: "usage billed", lookup: USAGE_BILLED, payer: "monthly_bill" },
      { billing: "not usage billed", lookup: NOT_USAGE_BILLED, payer: "unknown" },
    ])("answers $payer when $billing, with no balance", async ({ lookup, payer }) => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup });
      await world.buy({ usd: 5, atMs: NOW_MS - 2 * DAY_MS });
      world.state.ledgerFails = true;

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer,
        balanceNanoUsd: null,
      });
    });
  });

  describe("given a usage-billed organisation whose subscription has no payable PII price line", () => {
    /** @scenario "A usage-billed organisation with no PII price line falls back at $0 credits" */
    it.each([
      { line: "no line", piiLine: { carried: false } as const },
      { line: "a line added after now", piiLine: { carried: true, addedAtMs: NOW_MS + DAY_MS } },
    ])("answers none with $line, since the bill could not charge it", async ({ piiLine }) => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });
      world.state.piiLine = piiLine;

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "none",
        balanceNanoUsd: 0,
      });
      await expect(world.credits.summary({ ...ORG, available: true })).resolves.toMatchObject({
        payer: "none",
        planLabel: "pay_as_you_go",
      });
    });

    it("answers credits while a balance is left, without asking for the line", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });
      world.state.piiLine = { carried: false };
      world.state.piiLineFails = true;
      await world.buy({ usd: 5, atMs: NOW_MS - DAY_MS });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toMatchObject({ payer: "credits" });
    });

    it("answers monthly_bill when the line cannot be read, as a failed balance read does", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });
      world.state.piiLineFails = true;

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "monthly_bill",
        balanceNanoUsd: 0,
      });
    });
  });

  describe("given the organisation lookup itself fails", () => {
    it("throws, which the caller treats as unknown", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      world.state.lookupFails = true;

      await expect(world.credits.getCreditPayer(ORG)).rejects.toThrow("Postgres is unreachable");
    });
  });

  describe("given $5 of credits, a $3 guardrail check before acceptance and $1 of Strict after", () => {
    /** @scenario "The payer follows credits, then the monthly bill, then nobody" */
    it("answers credits with $4 left, whatever the billing", async () => {
      const acceptedAtMs = NOW_MS - 3 * DAY_MS;
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED, acceptedAtMs });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "guardrail", atMs: NOW_MS - 4 * DAY_MS, usd: 3 });
      world.spend({ requestId: "strict", atMs: NOW_MS - DAY_MS, usd: 1 });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 4 * DOLLAR_NANO_USD,
      });
      expect(world.rowReads[0]?.fromMs).toBe(acceptedAtMs);
    });
  });

  describe("given $2 of spend in a window before a purchase and $1 after it", () => {
    /** @scenario "Spend before a purchase is never paid from it" */
    it("counts all $3 as billable in the window and only the $1 after as credit-paid", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      world.spend({ requestId: "before", atMs: NOW_MS - 10 * DAY_MS, usd: 2 });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "after", atMs: NOW_MS - DAY_MS, usd: 1 });

      await expect(
        world.credits.findCreditSpendInWindow({
          ...ORG,
          requestType: PII,
          fromMs: NOW_MS - 14 * DAY_MS,
          toMs: NOW_MS,
        }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 3 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: DOLLAR_NANO_USD,
      });
    });
  });

  describe("given an organisation that never accepted the Strict price", () => {
    it("keeps the whole purchase, reading only model calls, since no Strict row is billable", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, acceptedAtMs: null });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "guardrail", atMs: NOW_MS - DAY_MS, usd: 3 });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 5 * DOLLAR_NANO_USD,
      });
      // Model calls need no acceptance (ADR-252 decision 1), so only they are read.
      expect(world.rowReads.map(({ requestType }) => requestType)).toEqual([
        LANGWATCH_MODELS_REQUEST_TYPE,
      ]);
    });
  });

  describe("given $10 with $6 left whose payment is then disputed", () => {
    it("drops the balance by $6 and the payer to none", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS, intent: "pi_1" });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 4 });
      await world.purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_1",
        at: instantOf(NOW_MS - DAY_MS),
      });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "none",
        balanceNanoUsd: 0,
      });
    });
  });

  describe("given a purchase disputed in January and won in February", () => {
    /** @scenario "A dispute won in a later month never lowers a month already sent" */
    it("keeps January's credit-paid part as it was sent, and pays only spend after the win", async () => {
      const jan = { fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2026, 1, 1) };
      const feb = { fromMs: Date.UTC(2026, 1, 1), toMs: Date.UTC(2026, 2, 1) };
      const world = creditsWorld({ nowMs: Date.UTC(2026, 0, 31) });
      await world.buy({ usd: 10, atMs: Date.UTC(2026, 0, 2), intent: "pi_1" });
      world.spend({ requestId: "jan-paid", atMs: Date.UTC(2026, 0, 5), usd: 2 });
      await world.purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_1",
        at: instantOf(Date.UTC(2026, 0, 20)),
      });
      world.spend({ requestId: "jan-disputed", atMs: Date.UTC(2026, 0, 25), usd: 3 });
      const janSent = await world.credits.findCreditSpendInWindow({
        ...ORG,
        requestType: PII,
        ...jan,
      });

      world.state.nowMs = Date.UTC(2026, 1, 20);
      await world.purchases.markDisputeWon({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_1",
        at: instantOf(Date.UTC(2026, 1, 5)),
      });
      world.spend({ requestId: "feb-before-win", atMs: Date.UTC(2026, 1, 3), usd: 1 });
      world.spend({ requestId: "feb-after-win", atMs: Date.UTC(2026, 1, 10), usd: 1 });

      expect(janSent).toEqual({
        outcome: "allocated",
        billableNanoUsd: 5 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: 2 * DOLLAR_NANO_USD,
      });
      await expect(
        world.credits.findCreditSpendInWindow({ ...ORG, requestType: PII, ...jan }),
      ).resolves.toEqual(janSent);
      await expect(
        world.credits.findCreditSpendInWindow({ ...ORG, requestType: PII, ...feb }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 2 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: DOLLAR_NANO_USD,
      });
    });
  });

  describe("given a refund of part of a purchase with money left", () => {
    /** @scenario "Any refund stops a purchase's remaining credit" */
    it("stops all of the purchase's remaining credit from the refund on", async () => {
      const world = creditsWorld({ nowMs: NOW_MS });
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS, intent: "pi_1" });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 4 });
      await world.purchases.markRefunded({
        stripePaymentIntentId: "pi_1",
        at: instantOf(NOW_MS - 2 * DAY_MS),
      });
      world.spend({ requestId: "r2", atMs: NOW_MS - DAY_MS, usd: 1 });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toEqual({
        payer: "none",
        balanceNanoUsd: 0,
      });
      await expect(
        world.credits.findCreditSpendInWindow({
          ...ORG,
          requestType: PII,
          fromMs: NOW_MS - 5 * DAY_MS,
          toMs: NOW_MS,
        }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 5 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: 4 * DOLLAR_NANO_USD,
      });
    });
  });

  describe("given a purchase every month for 13 months and Strict spend every day", () => {
    /** @scenario "A year of monthly purchases reads one sum per stretch and day, not every row" */
    it("answers at most one sum per stretch and day, and the same amounts as allocation over every row", async () => {
      const startMs = Date.UTC(2025, 0, 3);
      const nowMs = Date.UTC(2026, 1, 10);
      const world = creditsWorld({ nowMs, lookup: USAGE_BILLED });
      for (let month = 0; month < 13; month++) {
        const atMs = Date.UTC(2025, month, 3, 9);
        await world.buy({ usd: 10, atMs, intent: `pi_${month}` });
      }
      await world.purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_4",
        at: instantOf(Date.UTC(2025, 4, 20)),
      });
      await world.purchases.markDisputeWon({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_4",
        at: instantOf(Date.UTC(2025, 5, 2)),
      });
      await world.purchases.markRefunded({
        stripePaymentIntentId: "pi_8",
        at: instantOf(Date.UTC(2025, 8, 15)),
      });
      for (let day = 0; startMs + day * DAY_MS < nowMs; day++) {
        for (const hour of [1, 13]) {
          const atMs = startMs + day * DAY_MS + hour * 3_600_000;
          world.spend({ requestId: `r${day}-${hour}`, atMs, usd: 0.17 });
        }
      }
      const purchases = (await world.purchases.findByOrganization(ORG)).map(
        creditAllocationPurchaseOf,
      );
      const allRows = world.store.gatewaySpend.map(({ requestId, occurredAtMs, costNanoUsd }) => ({
        requestId: requestId ?? "",
        occurredAtMs,
        costNanoUsd,
      }));
      const everyRow = allocateCredits({ purchases, rows: allRows });

      const payer = await world.credits.getCreditPayer(ORG);
      expect(payer.balanceNanoUsd).toBe(
        creditBalanceNanoUsdAt({ purchases, ...everyRow, atMs: nowMs }),
      );
      for (let month = 0; month < 13; month++) {
        const window = { fromMs: Date.UTC(2025, month, 1), toMs: Date.UTC(2025, month + 1, 1) };
        const read = await world.credits.findCreditSpendInWindow({
          ...ORG,
          requestType: PII,
          ...window,
        });
        expect(read).toEqual({
          outcome: "allocated",
          ...creditSpendInWindow({ rows: allRows, perRow: everyRow.perRow, ...window }),
        });
      }
      const stretches = 5 * purchases.length + 3;
      const days = Math.ceil((nowMs - startMs) / DAY_MS);
      expect(Math.max(...world.answeredSizes)).toBeLessThanOrEqual(stretches + days);
      expect(Math.max(...world.answeredSizes)).toBeLessThan(allRows.length);
    });
  });

  describe("when the Credits box is read", () => {
    describe("given a purchase expiring in 20 days and one expiring in 90 days", () => {
      /** @scenario "The summary shows this month's credit spend and what expires within 30 days" */
      it("counts only this month's credit spend and the first purchase's money left", async () => {
        const world = creditsWorld({ nowMs: NOW_MS });
        const in20Days = Temporal.Instant.fromEpochMilliseconds(NOW_MS + 20 * DAY_MS)
          .toZonedDateTimeISO("UTC")
          .subtract({ months: 12 }).epochMilliseconds;
        const in90Days = Temporal.Instant.fromEpochMilliseconds(NOW_MS + 90 * DAY_MS)
          .toZonedDateTimeISO("UTC")
          .subtract({ months: 12 }).epochMilliseconds;
        await world.buy({ usd: 5, atMs: in20Days });
        await world.buy({ usd: 10, atMs: in90Days });
        world.spend({ requestId: "last-month", atMs: Date.UTC(2026, 1, 20), usd: 1 });
        world.spend({ requestId: "this-month", atMs: Date.UTC(2026, 2, 2), usd: 0.84 });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary).toMatchObject({
          available: true,
          balanceUsd: 13.16,
          runningLow: false,
          payer: "credits",
          spentFromCreditsThisMonthUsd: 0.84,
          expiringIn30DaysUsd: 3.16,
        });
        expect(
          summary.purchases.map(({ amountUsd, remainingUsd }) => [amountUsd, remainingUsd]),
        ).toEqual([
          [10, 10],
          [5, 3.16],
        ]);
      });
    });

    describe("given an active, a spent, an expired, a disputed and a refunded purchase", () => {
      /** @scenario "Each purchase shows whether it is active, used, expired, disputed or refunded" */
      it("shows each status, money left on the active one and what the expired one left unused", async () => {
        const world = creditsWorld({ nowMs: NOW_MS });
        await world.buy({ usd: 2, atMs: Date.UTC(2025, 0, 10) });
        await world.buy({ usd: 1, atMs: Date.UTC(2026, 2, 1) });
        await world.buy({ usd: 10, atMs: Date.UTC(2026, 2, 5) });
        await world.buy({ usd: 10, atMs: Date.UTC(2026, 2, 6), intent: "pi_disputed" });
        await world.buy({ usd: 5, atMs: Date.UTC(2026, 2, 8), intent: "pi_refunded" });
        world.spend({ requestId: "r1", atMs: Date.UTC(2026, 2, 3), usd: 1 });
        await world.purchases.markDisputeOpened({
          stripeDisputeId: "dp_1",
          stripePaymentIntentId: "pi_disputed",
          at: instantOf(Date.UTC(2026, 2, 7)),
        });

        await world.purchases.markRefunded({
          stripePaymentIntentId: "pi_refunded",
          at: instantOf(Date.UTC(2026, 2, 9)),
        });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary.purchases.map(({ status, remainingUsd }) => [status, remainingUsd])).toEqual(
          [
            ["refunded", 0],
            ["disputed", 0],
            ["active", 10],
            ["used", 0],
            ["expired", 2],
          ],
        );
        expect(summary.balanceUsd).toBe(10);
      });
    });

    describe("given a purchase that expired before this month with part of it spent", () => {
      /** @scenario "Each purchase shows whether it is active, used, expired, disputed or refunded" */
      it("shows what it left unused, not what it was bought for", async () => {
        const world = creditsWorld({ nowMs: Date.UTC(2026, 1, 15) });
        await world.buy({ usd: 10, atMs: Date.UTC(2025, 0, 10) });
        world.spend({ requestId: "r1", atMs: Date.UTC(2025, 11, 1), usd: 4 });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary.purchases.map(({ status, remainingUsd }) => [status, remainingUsd])).toEqual(
          [["expired", 6]],
        );
        expect(summary.balanceUsd).toBe(0);
      });

      it("still counts only this month's credit spend while it reads back that far", async () => {
        const world = creditsWorld({ nowMs: Date.UTC(2026, 1, 15) });
        await world.buy({ usd: 10, atMs: Date.UTC(2025, 0, 10) });
        await world.buy({ usd: 10, atMs: Date.UTC(2025, 11, 20) });
        world.spend({ requestId: "r1", atMs: Date.UTC(2026, 0, 20), usd: 1 });
        world.spend({ requestId: "r2", atMs: Date.UTC(2026, 1, 5), usd: 3 });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary.spentFromCreditsThisMonthUsd).toBe(3);
        expect(summary.balanceUsd).toBe(6);
      });
    });

    describe("given a Growth organisation whose plan reads Free while its subscription bills", () => {
      it("reads Pay as you go and the monthly bill once credits are spent", async () => {
        const world = creditsWorld({
          nowMs: NOW_MS,
          lookup: USAGE_BILLED,
          plan: { type: "FREE", free: true },
        });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary).toMatchObject({ planLabel: "pay_as_you_go", payer: "monthly_bill" });
      });
    });

    describe("given the plan and the request", () => {
      it.each([
        {
          plan: { type: "GROWTH_SEAT_EUR_MONTHLY", free: false },
          lookup: USAGE_BILLED,
          planLabel: "pay_as_you_go",
          currency: "EUR",
        },
        {
          plan: { type: "FREE", free: true },
          lookup: NOT_USAGE_BILLED,
          planLabel: "free",
          currency: "USD",
        },
        {
          plan: { type: "LAUNCH", free: false },
          lookup: NOT_USAGE_BILLED,
          planLabel: "other",
          currency: "USD",
        },
      ])(
        "reads $planLabel in $currency for a $plan.type plan",
        async ({ plan, lookup, planLabel, currency }) => {
          const world = creditsWorld({ nowMs: NOW_MS, lookup, plan, detectedCurrency: "USD" });

          const summary = await world.credits.summary({ ...ORG, available: false });

          expect(summary).toMatchObject({ available: false, planLabel, currency });
        },
      );
    });

    describe("given balances around the running-low line", () => {
      it.each([
        { usd: 1.5, runningLow: true },
        { usd: 2, runningLow: true },
        { usd: 5, runningLow: false },
        { usd: 0, runningLow: false },
      ])("reads running low $runningLow at $usd dollars", async ({ usd, runningLow }) => {
        const world = creditsWorld({ nowMs: NOW_MS });
        if (usd > 0) await world.buy({ usd, atMs: NOW_MS - DAY_MS });

        const summary = await world.credits.summary({ ...ORG, available: true });

        expect(summary).toMatchObject({ balanceUsd: usd, runningLow });
      });
    });
  });
});
