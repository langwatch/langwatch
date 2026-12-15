// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The monthly report with prepaid credits paying API calls to LangWatch models: the Instant Evals
 * meter bills model calls minus what credits paid, the Strict meter only Strict (ADR-252 d6).
 * @see enterprise/modules/billing/specs/model-credits.feature
 */
import { BILLING_REPORT_COMMAND_TYPES } from "@langwatch/enterprise-billing-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  INSTANT_EVAL_REQUEST_TYPE,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import { INSTANT_EVAL_USD_EVENT_NAME } from "../../rules/instant-eval-meter.rules.ts";
import { isMeteredSpend } from "../../rules/metered-spend-report.rules.ts";
import { PII_REDACTION_USD_EVENT_NAME } from "../../rules/pii-redaction-meter.rules.ts";
import {
  creditsWorld,
  ORG,
  PROJECT,
  USAGE_BILLED,
} from "../../services/__tests__/credit-balance.fixture.ts";
import { BillingErrorReporterService } from "../../services/billing-error-reporter.service.ts";
import { InstantEvalSpendQueryService } from "../../services/instant-eval-spend-query.service.ts";
import { PiiRedactionSpendQueryService } from "../../services/pii-redaction-spend-query.service.ts";
import type { UsageReportingService } from "../../services/usage-reporting.service.ts";
import { ReportUsageForMonthCommandHandler } from "../report-usage-for-month.commands.ts";

const JANUARY = "2026-01";
const jan = (day: number, hour = 12) => Date.UTC(2026, 0, day, hour);
const FEBRUARY_1ST = Date.UTC(2026, 1, 1);

/** January's report with both usage meters provisioned and both price lines carried. */
function monthlyReport(world: ReturnType<typeof creditsWorld>) {
  const repositories = MemoryBillingRepositories.create();
  const sent: Record<string, number[]> = {};
  const peers = {
    isSpendSourceAvailable: () => true,
    listProjectIds: async () => [PROJECT],
    sumSpendNanoUsdByRequestType: world.ledger.sumSpendNanoUsdByRequestType.bind(world.ledger),
    findCreditSpendInWindow: world.credits.findCreditSpendInWindow.bind(world.credits),
  };
  const instantEvals = InstantEvalSpendQueryService.create(peers);
  const piiRedaction = PiiRedactionSpendQueryService.create({
    ...peers,
    findPiiRedactionModelAcceptedAtMs: async () => world.state.acceptedAtMs,
  });
  const handler = ReportUsageForMonthCommandHandler.create({
    organizations: { getOrganizationForBilling: async () => world.state.lookup },
    billingCheckpoints: repositories.checkpoints,
    getUsageReportingService: () =>
      createApiFixture<UsageReportingService>({
        reportUsageDelta: async ({ events }) =>
          events.map((event) => {
            (sent[event.eventName] ??= []).push(event.value);
            return { identifier: event.identifier, reported: true, valueSent: event.value };
          }),
      }),
    queryInstantEvalSpendTotal: (input) => instantEvals.queryInstantEvalSpendTotal(input),
    isInstantEvalMeterProvisioned: () => true,
    queryPiiRedactionSpendTotal: (input) => piiRedaction.queryPiiRedactionSpendTotal(input),
    isPiiRedactionMeterProvisioned: () => true,
    subscriptionPriceLine: async () => ({ carried: true, addedAtMs: Date.UTC(2025, 11, 20) }),
    selfDispatch: async () => {},
    organizationCache: repositories.organizationCache,
    errorReporter: BillingErrorReporterService.create(),
    connectedUsageCeiling: async () => null,
  });

  return {
    sentTo: (meter: string) => (sent[meter] ?? []).reduce((sum, value) => sum + value, 0),
    report: () =>
      handler.handle({
        tenantId: createTenantId(ORG),
        aggregateId: ORG,
        type: BILLING_REPORT_COMMAND_TYPES.REPORT_USAGE_FOR_MONTH,
        data: { organizationId: ORG, billingMonth: JANUARY, tenantId: ORG, occurredAt: 0 },
      }),
  };
}

function modelCall(world: ReturnType<typeof creditsWorld>, day: number, usd: number) {
  world.spend({
    requestId: `model_${day}`,
    atMs: jan(day),
    usd,
    requestType: LANGWATCH_MODELS_REQUEST_TYPE,
  });
}

describe("the monthly report with credits paying model calls", () => {
  describe("given $10 bought on January 1st, $12 of model calls and $3 of in-platform Instant Evals", () => {
    /** @scenario "A usage-billed organisation pays model calls from credits first, then the bill" */
    it("sends $5 on the Instant Evals meter: the $3 in-platform and the $2 credits did not pay", async () => {
      const world = creditsWorld({ nowMs: FEBRUARY_1ST, lookup: USAGE_BILLED, acceptedAtMs: null });
      await world.buy({ usd: 10, atMs: jan(1, 0) });
      for (const day of [2, 3, 4]) modelCall(world, day, 4);
      for (const day of [5, 6, 7]) {
        world.spend({
          requestId: `instant_${day}`,
          atMs: jan(day),
          usd: 1,
          requestType: INSTANT_EVAL_REQUEST_TYPE,
        });
      }
      const january = monthlyReport(world);

      await january.report();

      expect(january.sentTo(INSTANT_EVAL_USD_EVENT_NAME)).toBe(5);
    });
  });

  describe("given $10 bought, then $4 of model calls and $3 of Strict in January", () => {
    /** @scenario "The Strict meter does not count model calls paid from the same balance" */
    it("sends nothing on the Strict meter, since credits paid all of it", async () => {
      const world = creditsWorld({
        nowMs: FEBRUARY_1ST,
        lookup: USAGE_BILLED,
        acceptedAtMs: Date.UTC(2025, 11, 1),
      });
      await world.buy({ usd: 10, atMs: jan(1, 0) });
      modelCall(world, 5, 4);
      world.spend({ requestId: "strict_10", atMs: jan(10), usd: 3 });
      const january = monthlyReport(world);

      await january.report();

      expect(january.sentTo(PII_REDACTION_USD_EVENT_NAME)).toBe(0);
      expect(january.sentTo(INSTANT_EVAL_USD_EVENT_NAME)).toBe(0);
    });
  });

  describe("given no credit purchase and $2 of model calls in January", () => {
    /** @scenario "A usage-billed organisation with no credits pays model calls on the bill" */
    it("sends $2 on the Instant Evals meter", async () => {
      const world = creditsWorld({ nowMs: FEBRUARY_1ST, lookup: USAGE_BILLED, acceptedAtMs: null });
      modelCall(world, 8, 1.5);
      modelCall(world, 9, 0.5);
      const january = monthlyReport(world);

      await january.report();

      expect(january.sentTo(INSTANT_EVAL_USD_EVENT_NAME)).toBe(2);
    });
  });
});

describe("a confirmed model call", () => {
  /** @scenario "A confirmed model call starts the month's report" */
  it("is metered spend that dispatches its organisation's report", () => {
    expect(
      isMeteredSpend({
        spend: {
          organization_id: ORG,
          request_type: LANGWATCH_MODELS_REQUEST_TYPE,
          occurred_at: jan(3),
        },
      }),
    ).toBe(true);
  });
});
