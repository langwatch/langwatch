import { describe, expect, it } from "vitest";

import { MemoryStripeMetersChannel } from "../../channels/memory/memory.stripe-meters.channel.ts";
import { BILLABLE_EVENTS_EVENT_NAME } from "../../eventing/report-usage-for-month.commands.ts";
import { MemoryBillingOrganizationRepository } from "../../repositories/memory/memory.billing-account-facts.repository.ts";
import { MemoryBillingCheckpointRepository } from "../../repositories/memory/memory.billing-checkpoint.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import {
  billingMonthWindowMs,
  INSTANT_EVAL_USD_EVENT_NAME,
} from "../../rules/instant-eval-meter.rules.ts";
import { reconcileMeterTotals, reportedMetersOf } from "../meter-reconciliation-report.task.ts";

const EVENTS_METER_ID = "mtr_events";
const INSTANT_EVAL_METER_ID = "mtr_instant_eval";
const NOW_MS = Date.UTC(2026, 11, 3, 12, 0, 30);

function setup() {
  const store = MemoryBillingStore.create();
  const checkpoints = MemoryBillingCheckpointRepository.create(store);
  const organizations = MemoryBillingOrganizationRepository.create(store);
  const meters = MemoryStripeMetersChannel.create();

  const organization = ({
    id,
    stripeCustomerId,
  }: {
    id: string;
    stripeCustomerId: string | null;
  }) =>
    store.organizations.set(id, {
      id,
      name: id,
      stripeCustomerId,
      pricingModel: "SEAT_EVENT",
      currency: "EUR",
      selfHostedCustomer: false,
      teamIds: [],
      signupData: {},
    });
  const reported = ({
    organizationId,
    billingMonth,
    meter = BILLABLE_EVENTS_EVENT_NAME,
    total,
  }: {
    organizationId: string;
    billingMonth: string;
    meter?: string;
    total: number;
  }) => checkpoints.confirm({ organizationId, billingMonth, meter, lastReportedTotal: total });
  const stripeHolds = ({
    customerId,
    meterId = EVENTS_METER_ID,
    fromMonth = "2026-11",
    aggregatedValue,
  }: {
    customerId: string;
    meterId?: string;
    /** The first month reported: Stripe answers one summary starting where the window does. */
    fromMonth?: string;
    aggregatedValue: number;
  }) =>
    meters.seedSummary({
      summary: {
        meterId,
        customerId,
        startTime: billingMonthWindowMs(fromMonth).fromMs / 1000,
        aggregatedValue,
      },
    });
  const run = () =>
    reconcileMeterTotals({
      checkpoints,
      organizations,
      meters,
      reportedMeters: reportedMetersOf({
        meterIds: { BILLABLE_EVENTS: EVENTS_METER_ID, INSTANT_EVAL_USD: INSTANT_EVAL_METER_ID },
      }),
      nowMs: NOW_MS,
    });

  return { checkpoints, organization, reported, stripeHolds, run, store };
}

describe("reconcileMeterTotals", () => {
  describe("given an organization whose Stripe meters hold more than billing recorded as sent", () => {
    /** @scenario "The meter reconciliation report lists meters where Stripe holds more than billing recorded, and changes nothing" */
    it("lists each meter with billing's total, Stripe's total and the excess in the meter's own unit", async () => {
      const { organization, reported, stripeHolds, run } = setup();
      organization({ id: "org-acme", stripeCustomerId: "cus_acme" });
      await reported({ organizationId: "org-acme", billingMonth: "2026-10", total: 1_000 });
      await reported({ organizationId: "org-acme", billingMonth: "2026-11", total: 500 });
      await reported({
        organizationId: "org-acme",
        billingMonth: "2026-11",
        meter: INSTANT_EVAL_USD_EVENT_NAME,
        total: 25_000,
      });
      stripeHolds({ customerId: "cus_acme", fromMonth: "2026-10", aggregatedValue: 1_800 });
      stripeHolds({ customerId: "cus_acme", meterId: INSTANT_EVAL_METER_ID, aggregatedValue: 3 });

      const report = await run();

      expect(report.stripeAbove).toEqual([
        {
          organizationId: "org-acme",
          stripeCustomerId: "cus_acme",
          meter: BILLABLE_EVENTS_EVENT_NAME,
          firstMonth: "2026-10",
          lastMonth: "2026-11",
          ourTotal: 1_500,
          stripeTotal: 1_800,
          excess: 300,
        },
        {
          organizationId: "org-acme",
          stripeCustomerId: "cus_acme",
          meter: INSTANT_EVAL_USD_EVENT_NAME,
          firstMonth: "2026-11",
          lastMonth: "2026-11",
          ourTotal: 2.5,
          stripeTotal: 3,
          excess: 0.5,
        },
      ]);
    });
  });

  describe("given an organization whose Stripe meter holds exactly what billing recorded", () => {
    /** @scenario "The meter reconciliation report lists meters where Stripe holds more than billing recorded, and changes nothing" */
    it("does not list it and counts it as matched", async () => {
      const { organization, reported, stripeHolds, run } = setup();
      organization({ id: "org-globex", stripeCustomerId: "cus_globex" });
      await reported({ organizationId: "org-globex", billingMonth: "2026-11", total: 700 });
      stripeHolds({ customerId: "cus_globex", aggregatedValue: 700 });

      const report = await run();

      expect(report.stripeAbove).toEqual([]);
      expect(report.recheck).toEqual([]);
      expect(report.matched).toBe(1);
    });
  });

  describe("given an organization with a send still in flight", () => {
    /** @scenario "The meter reconciliation report lists meters where Stripe holds more than billing recorded, and changes nothing" */
    it("lists it to recheck, naming the pending month, and not as above", async () => {
      const { checkpoints, organization, reported, stripeHolds, run } = setup();
      organization({ id: "org-initech", stripeCustomerId: "cus_initech" });
      await reported({ organizationId: "org-initech", billingMonth: "2026-11", total: 400 });
      await checkpoints.writeIntent({
        organizationId: "org-initech",
        billingMonth: "2026-11",
        meter: BILLABLE_EVENTS_EVENT_NAME,
        lastReportedTotal: 400,
        pendingReportedTotal: 600,
        pendingSinceMs: NOW_MS,
      });
      stripeHolds({ customerId: "cus_initech", aggregatedValue: 600 });

      const report = await run();

      expect(report.stripeAbove).toEqual([]);
      expect(report.recheck).toEqual([
        expect.objectContaining({
          organizationId: "org-initech",
          reason: "pending",
          pendingMonths: ["2026-11"],
          ourTotal: 400,
          stripeTotal: 600,
        }),
      ]);
    });
  });

  describe("given an organization with no Stripe customer", () => {
    /** @scenario "The meter reconciliation report lists meters where Stripe holds more than billing recorded, and changes nothing" */
    it("skips it with a count", async () => {
      const { organization, reported, run } = setup();
      organization({ id: "org-umbrella", stripeCustomerId: null });
      await reported({ organizationId: "org-umbrella", billingMonth: "2026-11", total: 900 });

      const report = await run();

      expect(report.skippedNoStripeCustomer).toBe(1);
      expect(report.stripeAbove).toEqual([]);
    });
  });

  describe("given two organizations reporting to one Stripe customer", () => {
    it("lists them to recheck rather than as above, since Stripe sums both", async () => {
      const { organization, reported, stripeHolds, run } = setup();
      organization({ id: "org-hooli", stripeCustomerId: "cus_shared" });
      organization({ id: "org-hooli-labs", stripeCustomerId: "cus_shared" });
      await reported({ organizationId: "org-hooli", billingMonth: "2026-11", total: 100 });
      await reported({ organizationId: "org-hooli-labs", billingMonth: "2026-11", total: 100 });
      stripeHolds({ customerId: "cus_shared", aggregatedValue: 200 });

      const report = await run();

      expect(report.stripeAbove).toEqual([]);
      expect(report.recheck.map((line) => [line.organizationId, line.reason])).toEqual([
        ["org-hooli", "shared_customer"],
        ["org-hooli-labs", "shared_customer"],
      ]);
    });
  });

  describe("when the report runs", () => {
    /** @scenario "The meter reconciliation report lists meters where Stripe holds more than billing recorded, and changes nothing" */
    it("writes no checkpoint", async () => {
      const { organization, reported, stripeHolds, run, store } = setup();
      organization({ id: "org-acme", stripeCustomerId: "cus_acme" });
      await reported({ organizationId: "org-acme", billingMonth: "2026-11", total: 500 });
      stripeHolds({ customerId: "cus_acme", aggregatedValue: 800 });
      const before = structuredClone([...store.checkpoints.entries()]);

      await run();

      expect([...store.checkpoints.entries()]).toEqual(before);
    });
  });
});
