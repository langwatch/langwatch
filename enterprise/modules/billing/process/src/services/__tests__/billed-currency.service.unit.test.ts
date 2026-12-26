/**
 * @vitest-environment node
 * The currency an organization is really billed in.
 * Spec: enterprise/modules/billing/specs/billing.feature
 */
import Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { MemoryStripeCustomersChannel } from "../../channels/memory/memory.stripe-customers.channel.ts";
import { BilledCurrencyService } from "../billed-currency.service.ts";
import { StripeErrorTranslatorService } from "../stripe-error-translator.service.ts";

const ORGANIZATION = "org_acme";
const CUSTOMER = "cus_acme";

function billedIn({
  customerId = CUSTOMER,
  ...customer
}: {
  customerId?: string | null;
  currency?: string | null;
  deleted?: boolean;
} = {}) {
  const customers = MemoryStripeCustomersChannel.create();
  customers.seed({ id: CUSTOMER, ...customer });
  const service = BilledCurrencyService.create({
    customers,
    organizations: { findStripeCustomerId: async () => customerId },
    stripeErrors: StripeErrorTranslatorService.create(),
  });
  return {
    customers,
    currencyOn: (planType: string) =>
      service.getBilledCurrency({ organizationId: ORGANIZATION, planType }),
  };
}

describe("given an organization whose plan names no currency", () => {
  /** @scenario "The billed currency is the one Stripe holds the customer to" */
  it.each([
    ["ACCELERATE", "eur", "EUR"],
    ["ENTERPRISE", "eur", "EUR"],
    ["ACCELERATE", "usd", "USD"],
    ["ENTERPRISE", "usd", "USD"],
  ])("answers for %s what Stripe bills it in: %s", async (planType, currency, expected) => {
    await expect(billedIn({ currency }).currencyOn(planType)).resolves.toEqual({
      kind: "fixed",
      currency: expected,
    });
  });
});

describe("given a Growth plan", () => {
  /** @scenario "The billed currency is the one Stripe holds the customer to" */
  it("answers the plan's own currency without asking Stripe", async () => {
    const { customers, currencyOn } = billedIn({ currency: "usd" });
    customers.refuse({ operation: "getCustomer", error: new Error("not to be asked") });

    await expect(currencyOn("GROWTH_SEAT_EUR_MONTHLY")).resolves.toEqual({
      kind: "fixed",
      currency: "EUR",
    });
    await expect(currencyOn("GROWTH_SEAT_USD_ANNUAL")).resolves.toEqual({
      kind: "fixed",
      currency: "USD",
    });
  });
});

describe("given nothing that fixes a currency", () => {
  /** @scenario "No billed currency is answered when nothing fixes one" */
  it.each([
    ["no Stripe customer", { customerId: null }],
    ["a customer never invoiced", { currency: null }],
    ["a deleted customer", { deleted: true }],
    ["a currency we do not sell in", { currency: "gbp" }],
  ])("answers none for %s", async (_case, input) => {
    await expect(billedIn(input).currencyOn("ENTERPRISE")).resolves.toEqual({ kind: "not_fixed" });
  });
});

describe("given Stripe cannot be reached", () => {
  /** @scenario "A failed read of the billed currency is refused, never guessed" */
  it("refuses instead of answering a currency", async () => {
    const { customers, currencyOn } = billedIn({ currency: "eur" });
    customers.refuse({
      operation: "getCustomer",
      error: new Stripe.errors.StripeConnectionError({ message: "down", type: "api_error" }),
    });

    await expect(currencyOn("ENTERPRISE")).rejects.toMatchObject({
      code: "billing_provider_unavailable",
    });
  });
});
