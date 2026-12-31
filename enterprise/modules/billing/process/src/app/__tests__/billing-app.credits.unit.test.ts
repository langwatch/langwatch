// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * BillingModule answers who pays and the Credits box from billing's own purchases (ADR-250).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryConnectedInvoicingChannel } from "../../channels/memory/memory.connected-invoicing.channel.ts";
import { MemoryStripeCustomersChannel } from "../../channels/memory/memory.stripe-customers.channel.ts";
import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import { MemoryStripeMetersChannel } from "../../channels/memory/memory.stripe-meters.channel.ts";
import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import { MemoryStripePricesChannel } from "../../channels/memory/memory.stripe-prices.channel.ts";
import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import { MemoryStripeWebhooksChannel } from "../../channels/memory/memory.stripe-webhooks.channel.ts";
import type { CreditAutoTopUpRepository } from "../../repositories/credit-auto-top-up.repository.ts";
import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import type { ResourceLimitAlertService } from "../../services/resource-limit-alert.service.ts";
import type { UsageReportingService } from "../../services/usage-reporting.service.ts";
import type { UsageWarningService } from "../../services/usage-warning.service.ts";
import { type ConnectedBillingPeers, BillingModule } from "../billing.app.ts";

const ORG = "org_1";

function billingApp({
  isSaas,
  released,
}: {
  isSaas: boolean;
  released?: (input: { organizationId: string }) => Promise<boolean>;
}) {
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
    ...(released === undefined
      ? {}
      : { credits: { publicBaseUrl: "https://app.langwatch.example", released } }),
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
      const { app, buy } = billingApp({ isSaas: true, released: async () => true });
      await buy(5);

      await expect(app.getCreditPayer({ organizationId: ORG })).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 5_000_000_000,
      });
      await expect(app.creditsSummary({ organizationId: ORG })).resolves.toMatchObject({
        available: true,
        balanceUsd: 5,
        payer: "credits",
      });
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
      const { app } = billingApp({
        isSaas,
        ...(released === undefined ? {} : { released: async () => released }),
      });

      const summary = await app.creditsSummary({ organizationId: ORG });

      expect(summary.available).toBe(available);
    });
  });

  describe("when the release flag is read for an organisation", () => {
    /** @scenario "The Credits box reads the release flag billing reads before a purchase" */
    it("asks the composed release reader for that organisation", async () => {
      const asked: string[] = [];
      const { app } = billingApp({
        isSaas: true,
        released: async ({ organizationId }) => {
          asked.push(organizationId);
          return organizationId === ORG;
        },
      });

      await expect(app.creditsSummary({ organizationId: ORG })).resolves.toMatchObject({
        available: true,
      });
      await expect(app.creditsSummary({ organizationId: "org_other" })).resolves.toMatchObject({
        available: false,
      });
      expect(asked).toEqual([ORG, "org_other"]);
    });
  });
});

describe("BillingModule Credits box with auto top-up", () => {
  describe("when the auto top-up read fails", () => {
    /** @scenario "The Credits box loads when the auto top-up read fails" */
    it("answers the balance and history without the auto top-up row", async () => {
      const repositories = {
        ...MemoryBillingRepositories.create(),
        autoTopUps: createApiFixture<CreditAutoTopUpRepository>({
          findAgreements: async () => {
            throw new Error("agreements unreadable");
          },
        }),
      };
      const app = BillingModule.assemble({
        usageWarnings: createApiFixture<UsageWarningService>({}),
        resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
        repositories,
        config: {
          bankDetails: undefined,
          licensePaymentLinkId: undefined,
          isSaas: true,
          nodeEnvironment: "test",
        },
        peers: {
          licensing: createApiFixture<ConnectedBillingPeers["licensing"]>({}),
          authorization: createApiFixture<ConnectedBillingPeers["authorization"]>({}),
        },
        stripe: {
          channels: {
            webhooks: MemoryStripeWebhooksChannel.create({
              signingSecret: undefined,
              secretKey: "sk_test_memory",
            }),
            customers: MemoryStripeCustomersChannel.create(),
            subscriptions: MemoryStripeSubscriptionsChannel.create(),
            invoices: MemoryStripeInvoicesChannel.create(),
            prices: MemoryStripePricesChannel.create(),
            meters: MemoryStripeMetersChannel.create(),
            payments: MemoryStripePaymentsChannel.create(),
            connectedInvoicing: MemoryConnectedInvoicingChannel.create(),
          },
        },
        usageReporting: () => createApiFixture<UsageReportingService>({}, "usage meter"),
        credits: {
          publicBaseUrl: "https://app.langwatch.example",
          released: async () => true,
          autoTopUpReleased: async () => true,
        },
      });

      const summary = await app.creditsSummary({ organizationId: ORG });

      expect(summary).toMatchObject({ available: true, balanceUsd: 0 });
      expect(summary.autoTopUp).toMatchObject({ offered: false, status: "never" });
    });
  });
});

describe("BillingModule model call payer", () => {
  describe("given an install that is not LangWatch Cloud, with credits recorded", () => {
    /** @scenario "Off LangWatch Cloud the licence decides, not credits" */
    it("answers the licence and reads no balance", async () => {
      const { app, buy } = billingApp({ isSaas: false });
      await buy(5);

      await expect(app.getModelCallPayer({ organizationId: ORG })).resolves.toEqual({
        payer: "licence",
        balanceNanoUsd: null,
        hasPurchased: false,
      });
    });
  });

  describe("given LangWatch Cloud and an organisation that bought $5 of credits", () => {
    it("answers credits from billing's own purchases", async () => {
      const { app, buy } = billingApp({ isSaas: true });
      await buy(5);

      await expect(app.getModelCallPayer({ organizationId: ORG })).resolves.toEqual({
        payer: "credits",
        balanceNanoUsd: 5_000_000_000,
        hasPurchased: true,
      });
    });
  });
});
