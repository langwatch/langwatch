// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The monthly report bills only what prepaid credits did not pay, and its PII total never falls
 * (ADR-250 decisions 3, 5 and 6; the Invariants table). Real spend query and credits service over
 * memory purchases, a memory ledger and memory checkpoints.
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { BILLING_REPORT_COMMAND_TYPES } from "@langwatch/enterprise-billing-contract";
import { createTenantId } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import { PII_REDACTION_USD_EVENT_NAME } from "../../rules/pii-redaction-meter.rules.ts";
import {
  creditsWorld,
  DOLLAR_NANO_USD,
  ORG,
  PROJECT,
  USAGE_BILLED,
} from "../../services/__tests__/credit-balance.fixture.ts";
import { BillingErrorReporterService } from "../../services/billing-error-reporter.service.ts";
import { PiiRedactionSpendQueryService } from "../../services/pii-redaction-spend-query.service.ts";
import type { UsageReportingService } from "../../services/usage-reporting.service.ts";
import { ReportUsageForMonthCommandHandler } from "../report-usage-for-month.commands.ts";

const JANUARY = "2026-01";
const jan = (day: number, hour = 12) => Date.UTC(2026, 0, day, hour);
const FEBRUARY_1ST = Date.UTC(2026, 1, 1);
const ACCEPTED_BEFORE_THE_MONTH = Date.UTC(2025, 11, 1);
const PII_AT = { organizationId: ORG, billingMonth: JANUARY, meter: PII_REDACTION_USD_EVENT_NAME };

/** January's report for the world's organization, its PII line carried since before the month. */
function monthlyReport(world: ReturnType<typeof creditsWorld>) {
  const repositories = MemoryBillingRepositories.create();
  const sent: number[] = [];
  const piiRedaction = PiiRedactionSpendQueryService.create({
    isSpendSourceAvailable: () => true,
    listProjectIds: async () => [PROJECT],
    findPiiRedactionModelAcceptedAtMs: async () => world.state.acceptedAtMs,
    sumSpendNanoUsdByRequestType: (input) => world.ledger.sumSpendNanoUsdByRequestType(input),
    findCreditSpendInWindow: (input) => world.credits.findCreditSpendInWindow(input),
  });
  const handler = ReportUsageForMonthCommandHandler.create({
    organizations: { getOrganizationForBilling: async () => world.state.lookup },
    billingCheckpoints: repositories.checkpoints,
    getUsageReportingService: () =>
      createApiFixture<UsageReportingService>({
        reportUsageDelta: async ({ events }) =>
          events.map((event) => {
            if (event.eventName === PII_REDACTION_USD_EVENT_NAME) sent.push(event.value);
            return { identifier: event.identifier, reported: true, valueSent: event.value };
          }),
      }),
    queryInstantEvalSpendTotal: async () => ({ outcome: "unavailable" }),
    isInstantEvalMeterProvisioned: () => false,
    queryPiiRedactionSpendTotal: (input) => piiRedaction.queryPiiRedactionSpendTotal(input),
    isPiiRedactionMeterProvisioned: () => true,
    subscriptionPriceLine: async () => ({ carried: true, addedAtMs: Date.UTC(2025, 11, 20) }),
    selfDispatch: async () => {},
    organizationCache: repositories.organizationCache,
    errorReporter: BillingErrorReporterService.create(),
    connectedUsageCeiling: async () => null,
  });

  return {
    sent,
    checkpoint: () => repositories.checkpoints.findCheckpoint(PII_AT),
    report: () =>
      handler.handle({
        tenantId: createTenantId(ORG),
        aggregateId: ORG,
        type: BILLING_REPORT_COMMAND_TYPES.REPORT_USAGE_FOR_MONTH,
        data: { organizationId: ORG, billingMonth: JANUARY, tenantId: ORG, occurredAt: 0 },
      }),
  };
}

describe("the monthly report with prepaid credits", () => {
  describe("given $3 bought on January 1st, $3 of guardrail checks before Strict was accepted on the 10th and $5 of Strict after", () => {
    /** @scenario "Credits pay Strict only after acceptance and the bill takes the rest" */
    /** @scenario "Credit already bought pays the bill with the release flag off" */
    it("bills $2: credits pay $3 of the Strict spend and the guardrail checks draw nothing", async () => {
      const world = creditsWorld({
        nowMs: FEBRUARY_1ST,
        lookup: USAGE_BILLED,
        acceptedAtMs: jan(10, 0),
      });
      await world.buy({ usd: 3, atMs: jan(1, 0) });
      for (const day of [2, 5, 8])
        world.spend({ requestId: `guardrail_${day}`, atMs: jan(day), usd: 1 });
      for (const day of [11, 15, 20, 25, 30]) {
        world.spend({ requestId: `strict_${day}`, atMs: jan(day), usd: 1 });
      }
      const january = monthlyReport(world);

      await january.report();

      expect(january.sent).toEqual([2]);
      await expect(
        world.credits.findCreditSpendInWindow({
          organizationId: ORG,
          requestType: PII_REDACTION_REQUEST_TYPE,
          fromMs: jan(10, 0),
          toMs: FEBRUARY_1ST,
        }),
      ).resolves.toEqual({
        outcome: "allocated",
        billableNanoUsd: 5 * DOLLAR_NANO_USD,
        creditPaidNanoUsd: 3 * DOLLAR_NANO_USD,
      });
      await expect(
        world.credits.findCreditSpendInWindow({
          organizationId: ORG,
          requestType: PII_REDACTION_REQUEST_TYPE,
          fromMs: jan(1, 0),
          toMs: jan(10, 0),
        }),
      ).resolves.toEqual({ outcome: "allocated", billableNanoUsd: 0, creditPaidNanoUsd: 0 });
    });
  });

  describe("given January's PII total was already sent and credits are then bought mid-month", () => {
    /** @scenario "A purchase after a sent total never lowers it" */
    it("never sends below the sent total, and bills only what the new credits cannot cover", async () => {
      const world = creditsWorld({
        nowMs: FEBRUARY_1ST,
        lookup: USAGE_BILLED,
        acceptedAtMs: ACCEPTED_BEFORE_THE_MONTH,
      });
      for (const day of [10, 11, 12, 13, 14]) {
        world.spend({ requestId: `before_${day}`, atMs: jan(day), usd: 1 });
      }
      const january = monthlyReport(world);
      await january.report();

      await world.buy({ usd: 10, atMs: jan(15) });
      world.spend({ requestId: "after_16", atMs: jan(16), usd: 1 });
      world.spend({ requestId: "after_18", atMs: jan(18), usd: 1 });
      await january.report();
      world.spend({ requestId: "after_20", atMs: jan(20), usd: 12 });
      await january.report();

      expect(january.sent).toEqual([5, 4]);
      await expect(january.checkpoint()).resolves.toMatchObject({ lastReportedTotal: 90_000 });
    });

    /** @scenario "A purchase after a sent total never lowers it" */
    it("holds the sent total even when a purchase is stamped before spend already billed", async () => {
      const world = creditsWorld({
        nowMs: FEBRUARY_1ST,
        lookup: USAGE_BILLED,
        acceptedAtMs: ACCEPTED_BEFORE_THE_MONTH,
      });
      for (const day of [10, 11, 12, 13, 14]) {
        world.spend({ requestId: `billed_${day}`, atMs: jan(day), usd: 1 });
      }
      const january = monthlyReport(world);
      await january.report();

      await world.buy({ usd: 10, atMs: jan(5) });
      await january.report();

      expect(january.sent).toEqual([5]);
      await expect(january.checkpoint()).resolves.toMatchObject({
        lastReportedTotal: 50_000,
        pendingReportedTotal: null,
      });
    });
  });

  describe("given a Growth organisation whose plan reads Free while its subscription still bills", () => {
    /** @scenario "A Growth organisation whose payment failed is billed once" */
    it("bills its Strict spend once, after $1 of credits, and never again on the next run", async () => {
      const world = creditsWorld({
        nowMs: FEBRUARY_1ST,
        lookup: USAGE_BILLED,
        acceptedAtMs: ACCEPTED_BEFORE_THE_MONTH,
        plan: { type: "FREE", free: true },
      });
      await world.buy({ usd: 1, atMs: jan(1) });
      world.spend({ requestId: "req_b", atMs: jan(10), usd: 1 });
      world.spend({ requestId: "req_a", atMs: jan(10), usd: 1 });
      world.spend({ requestId: "req_c", atMs: jan(11), usd: 1 });
      const january = monthlyReport(world);

      await january.report();
      await january.report();

      expect(january.sent).toEqual([2]);
      await expect(world.credits.getCreditPayer({ organizationId: ORG })).resolves.toEqual({
        payer: "monthly_bill",
        balanceNanoUsd: 0,
      });
      await expect(
        world.credits.summary({ organizationId: ORG, available: true }),
      ).resolves.toMatchObject({ planLabel: "pay_as_you_go", payer: "monthly_bill" });
    });
  });
});
