// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * BillingModule answers who pays and the Credits box from billing's own purchases (ADR-250).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import type { ResourceLimitAlertService } from "../../services/resource-limit-alert.service.ts";
import type { UsageReportingService } from "../../services/usage-reporting.service.ts";
import type { UsageWarningService } from "../../services/usage-warning.service.ts";
import { type ConnectedBillingPeers, BillingModule } from "../billing.app.ts";

const ORG = "org_1";

function billingApp({ isSaas }: { isSaas: boolean }) {
  const repositories = MemoryBillingRepositories.create();
  const app = BillingModule.assemble({
    usageWarnings: createApiFixture<UsageWarningService>({}),
    resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
    repositories,
    config: {
      bankDetails: undefined,
      licensePaymentLinkId: undefined,
      isSaas,
      nodeEnvironment: "test",
    },
    peers: {
      licensing: createApiFixture<ConnectedBillingPeers["licensing"]>({}),
      authorization: createApiFixture<ConnectedBillingPeers["authorization"]>({}),
    },
    usageReporting: () => createApiFixture<UsageReportingService>({}, "usage meter"),
  });
  const buy = async (usd: number) => {
    const purchasedAt = nowInstant().subtract({ hours: 1 });
    await repositories.creditPurchases.recordPaid({
      organizationId: ORG,
      amountUsdCents: usd * 100,
      chargedAmountMinor: usd * 100,
      chargedCurrency: "USD",
      stripeCheckoutSessionId: `cs_${usd}`,
      stripePaymentIntentId: `pi_${usd}`,
      stripeInvoiceId: null,
      purchasedByUserId: null,
      purchasedAt,
      expiresAt: purchasedAt.toZonedDateTimeISO("UTC").add({ months: 12 }).toInstant(),
    });
  };
  return { app, buy };
}

describe("BillingModule prepaid credits", () => {
  describe("given an organisation that bought $5 of credits", () => {
    it("answers credits as the payer from billing's own purchases", async () => {
      const { app, buy } = billingApp({ isSaas: true });
      await buy(5);

      await expect(app.getCreditPayer({ organizationId: ORG })).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 5_000_000_000,
      });
      await expect(
        app.creditsSummary({ organizationId: ORG, released: true }),
      ).resolves.toMatchObject({ available: true, balanceUsd: 5, payer: "credits" });
    });
  });

  describe("when the Credits box is read", () => {
    it.each([
      { deployment: "LangWatch Cloud, released", isSaas: true, released: true, available: true },
      {
        deployment: "LangWatch Cloud, not released",
        isSaas: true,
        released: false,
        available: false,
      },
      {
        deployment: "LangWatch Cloud, flag unread",
        isSaas: true,
        released: undefined,
        available: false,
      },
      { deployment: "self-hosted, released", isSaas: false, released: true, available: false },
    ])("is available $available on $deployment", async ({ isSaas, released, available }) => {
      const { app } = billingApp({ isSaas });

      const summary = await app.creditsSummary({
        organizationId: ORG,
        ...(released === undefined ? {} : { released }),
      });

      expect(summary.available).toBe(available);
    });
  });
});
