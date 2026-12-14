/**
 * @vitest-environment node
 * A credits purchase's one-off invoice is the VAT receipt, so it shows in the Invoices list
 * of an organisation that holds no subscription (ADR-250).
 */
import { describe, expect, it } from "vitest";

import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import { MemoryBillingOrganizationRepository } from "../../repositories/memory/memory.billing-account-facts.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { BillingInvoicesService } from "../billing-invoices.service.ts";
import { StripeErrorTranslatorService } from "../stripe-error-translator.service.ts";

describe("given a free organisation that bought credits", () => {
  it("lists the one-off credits invoice with its receipt links", async () => {
    const store = MemoryBillingStore.create();
    store.organizations.set("org_free", {
      id: "org_free",
      name: "Free Org",
      stripeCustomerId: "cus_free",
      pricingModel: null,
      currency: null,
      selfHostedCustomer: false,
      teamIds: [],
      signupData: {},
    });
    const stripeInvoices = MemoryStripeInvoicesChannel.create();
    stripeInvoices.seed({
      invoice: {
        id: "in_credits",
        customerId: "cus_free",
        number: "LW-0001",
        created: 1_797_000_000,
        amountDue: 1029,
        currency: "eur",
        status: "paid",
        pdfUrl: "https://pay.example.test/in_credits.pdf",
        hostedUrl: "https://pay.example.test/in_credits",
      },
    });
    const invoices = BillingInvoicesService.create({
      organizationRepository: MemoryBillingOrganizationRepository.create(store),
      stripeInvoices,
      stripeErrors: StripeErrorTranslatorService.create(),
    });

    await expect(invoices.listInvoices({ organizationId: "org_free" })).resolves.toEqual([
      {
        id: "in_credits",
        number: "LW-0001",
        date: 1_797_000_000,
        amountDue: 1029,
        currency: "eur",
        status: "paid",
        pdfUrl: "https://pay.example.test/in_credits.pdf",
        hostedUrl: "https://pay.example.test/in_credits",
      },
    ]);
  });
});
