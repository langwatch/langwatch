/**
 * @vitest-environment node
 * Buying prepaid credits (ADR-250): limits and availability refused by name before any
 * checkout, the charge in the Plan & billing currency, and a one-off checkout with a receipt.
 */
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import { MemoryStripeCustomersChannel } from "../../channels/memory/memory.stripe-customers.channel.ts";
import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import { CreditCheckoutService } from "../credit-checkout.service.ts";
import { StripeCustomerCurrencyService } from "../stripe-customer-currency.service.ts";
import { StripeErrorTranslatorService } from "../stripe-error-translator.service.ts";

const ORGANIZATION = "org_acme";
const CUSTOMER = "cus_acme";

function world({
  isSaas = true,
  released = true,
  customerCurrency = null,
  autoTopUpReleased = true,
}: {
  isSaas?: boolean;
  released?: boolean;
  customerCurrency?: string | null;
  autoTopUpReleased?: boolean;
} = {}) {
  const customers = MemoryStripeCustomersChannel.create();
  customers.seed({ id: CUSTOMER, currency: customerCurrency });
  const payments = MemoryStripePaymentsChannel.create();
  const customerLookups: string[] = [];
  const checkout = CreditCheckoutService.create({
    availability: {
      isSaas,
      isReleased: async ({ organizationId }) => released && organizationId === ORGANIZATION,
      isAutoTopUpReleased: async () => autoTopUpReleased,
    },
    customers: {
      getOrCreateCustomerId: async ({ organizationId }) => {
        customerLookups.push(organizationId);
        return CUSTOMER;
      },
    },
    customerCurrency: StripeCustomerCurrencyService.create({
      customers,
      stripeErrors: StripeErrorTranslatorService.create(),
    }),
    payments,
    publicBaseUrl: "https://app.example.test",
  });
  const buy = (input: {
    amountUsd: number;
    currency?: "USD" | "EUR";
    returnTo?: "billing" | "data_privacy";
    autoTopUp?: { thresholdUsd: number; monthlyLimitUsd: number };
  }) =>
    checkout.buy({
      organizationId: ORGANIZATION,
      customerEmail: "ana@acme.test",
      purchasedByUserId: "user_ana",
      ...input,
    });
  return { buy, payments, customerLookups };
}

async function refusalOf(promise: Promise<unknown>): Promise<HandledError> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!HandledError.isHandled(error)) throw new Error("expected a handled refusal");
  return error;
}

describe("buying credits", () => {
  it("opens a one-off checkout for the amount with a receipt and answers its address", async () => {
    const { buy, payments } = world();

    const checkout = await buy({ amountUsd: 25 });

    const [session] = payments.checkoutSessions;
    expect(checkout).toEqual({ url: session?.url });
    expect(session?.request).toEqual({
      customerId: CUSTOMER,
      currency: "usd",
      line: { name: "LangWatch credits", unitAmountMinor: 2500 },
      metadata: {
        purpose: "langwatch_credits",
        organizationId: ORGANIZATION,
        amountUsdCents: "2500",
        chargedAmountMinor: "2500",
        chargedCurrency: "USD",
        returnTo: "billing",
        purchasedByUserId: "user_ana",
      },
      successUrl:
        "https://app.example.test/settings/subscription?credits=paid&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://app.example.test/settings/subscription?credits=cancelled",
      clientReferenceId: `credits_${ORGANIZATION}`,
    });
  });

  it("returns to Data privacy when the buyer came from there", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 10, returnTo: "data_privacy" });

    expect(payments.checkoutSessions[0]?.request.successUrl).toBe(
      "https://app.example.test/settings/data-privacy?credits=paid&session_id={CHECKOUT_SESSION_ID}",
    );
  });

  /** @scenario "A euro buyer pays as many euros as dollars of credits" */
  it("charges $25 as 2500 euro cents for a euro buyer", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 25, currency: "EUR" });

    const request = payments.checkoutSessions[0]?.request;
    expect(request?.currency).toBe("eur");
    expect(request?.line.unitAmountMinor).toBe(2500);
    expect(request?.metadata).toMatchObject({ amountUsdCents: "2500", chargedAmountMinor: "2500" });
  });

  it.each(["EUR", "USD"] as const)(
    "charges every preset and an odd custom amount as the same number in %s",
    async (currency) => {
      const { buy, payments } = world();

      for (const amountUsd of [10, 25, 50, 100, 37.5]) await buy({ amountUsd, currency });

      expect(payments.checkoutSessions.map(({ request }) => request.line.unitAmountMinor)).toEqual([
        1000, 2500, 5000, 10000, 3750,
      ]);
    },
  );

  it("refuses 5 in euros as below the €10 minimum", async () => {
    const { buy, payments } = world();

    const refusal = await refusalOf(buy({ amountUsd: 5, currency: "EUR" }));

    expect(refusal.code).toBe("credit_amount_below_minimum");
    expect(payments.checkoutSessions).toEqual([]);
  });

  it.each([10, 25, 50, 100, 37.5])(
    "agrees a euro auto top-up of %s at the same number, threshold and limit kept",
    async (amountUsd) => {
      const { buy, payments } = world({ customerCurrency: "eur" });

      await buy({ amountUsd, autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 200 } });

      const request = payments.checkoutSessions[0]?.request;
      const minor = String(amountUsd * 100);
      expect(request?.line.unitAmountMinor).toBe(amountUsd * 100);
      expect(request?.metadata).toMatchObject({
        amountUsdCents: minor,
        chargedAmountMinor: minor,
        autoTopUpThresholdUsdCents: "500",
        autoTopUpMonthlyLimitUsdCents: "20000",
      });
    },
  );

  /** @scenario "A dollar buyer is charged the dollar amount" */
  it("charges $10 as 1000 cents in USD", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 10, currency: "USD" });

    expect(payments.checkoutSessions[0]?.request.line.unitAmountMinor).toBe(1000);
  });

  it("charges in the customer's locked currency over the one asked for", async () => {
    const { buy, payments } = world({ customerCurrency: "eur" });

    await buy({ amountUsd: 10, currency: "USD" });

    const request = payments.checkoutSessions[0]?.request;
    expect(request?.currency).toBe("eur");
    expect(request?.line.unitAmountMinor).toBe(1000);
  });

  /** @scenario "A purchase below $10 is refused by name" */
  it("refuses $9.99 with credit_amount_below_minimum and opens no checkout", async () => {
    const { buy, payments, customerLookups } = world();

    const refusal = await refusalOf(buy({ amountUsd: 9.99 }));

    expect(refusal.code).toBe("credit_amount_below_minimum");
    expect(payments.checkoutSessions).toEqual([]);
    expect(customerLookups).toEqual([]);
  });

  /** @scenario "A purchase above $5,000 is refused by name" */
  it("refuses $5,000.01 with credit_amount_above_maximum and opens no checkout", async () => {
    const { buy, payments } = world();

    const refusal = await refusalOf(buy({ amountUsd: 5000.01 }));

    expect(refusal.code).toBe("credit_amount_above_maximum");
    expect(payments.checkoutSessions).toEqual([]);
  });

  it("sells exactly $10 and exactly $5,000", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 10 });
    await buy({ amountUsd: 5000 });

    expect(payments.checkoutSessions.map((s) => s.request.line.unitAmountMinor)).toEqual([
      1000, 500000,
    ]);
  });

  /** @scenario "Buying is refused while credits are unavailable" */
  it("refuses with credits_unavailable while the release flag is off", async () => {
    const { buy, payments } = world({ released: false });

    const refusal = await refusalOf(buy({ amountUsd: 25 }));

    expect(refusal.code).toBe("credits_unavailable");
    expect(refusal.meta).toMatchObject({ reason: "not_released" });
    expect(payments.checkoutSessions).toEqual([]);
  });

  /** @scenario "Buying is refused while credits are unavailable" */
  it("refuses with credits_unavailable off LangWatch Cloud", async () => {
    const { buy, payments } = world({ isSaas: false });

    const refusal = await refusalOf(buy({ amountUsd: 25 }));

    expect(refusal.code).toBe("credits_unavailable");
    expect(refusal.meta).toMatchObject({ reason: "not_cloud" });
    expect(payments.checkoutSessions).toEqual([]);
  });
});

describe("buying credits with auto top-up ticked (ADR-253)", () => {
  /** @scenario "A purchase with auto top-up ticked saves a card for off-session use" */
  it("saves the card, takes cards only and carries the threshold, limit and terms version", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 25, autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 } });

    const [session] = payments.checkoutSessions;
    expect(session?.request.metadata).toMatchObject({
      autoTopUpThresholdUsdCents: "500",
      autoTopUpMonthlyLimitUsdCents: "10000",
      autoTopUpTermsVersion: "2026-12-16",
    });
    expect(session?.request.saveCardForAutoTopUp?.termsText).toBe(
      "Auto top-up: when your balance falls below $5, LangWatch charges the card you pay with " +
        "$25 + VAT for $25 of credits, up to $100 of credits a month (UTC). Credits expire 12 " +
        "months after each top-up. Turn it off any time on Plan & billing.",
    );
  });

  it("states a euro charge in euros", async () => {
    const { buy, payments } = world({ customerCurrency: "eur" });

    await buy({ amountUsd: 25, autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 } });

    expect(payments.checkoutSessions[0]?.request.saveCardForAutoTopUp?.termsText).toContain(
      "charges the card you pay with €25 + VAT for $25 of credits",
    );
  });

  /** @scenario "A purchase without the box ticked saves no card" */
  it("saves no card when the box is unticked", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 25 });

    const [session] = payments.checkoutSessions;
    expect(session?.request.saveCardForAutoTopUp).toBeUndefined();
    expect(session?.request.metadata).not.toHaveProperty("autoTopUpThresholdUsdCents");
  });

  /** @scenario "A threshold below $5 or above the amount is refused by name" */
  it.each([4.99, 30])(
    "refuses a $%s threshold for $25 before any checkout",
    async (thresholdUsd) => {
      const { buy, payments } = world();

      const error = await refusalOf(
        buy({ amountUsd: 25, autoTopUp: { thresholdUsd, monthlyLimitUsd: 100 } }),
      );

      expect(error.code).toBe("auto_top_up_threshold_out_of_range");
      expect(payments.checkoutSessions).toHaveLength(0);
    },
  );

  /** @scenario "A monthly limit below the amount is refused by name" */
  it.each([20, 50_001])("refuses a $%s monthly limit for $25", async (monthlyLimitUsd) => {
    const { buy, payments } = world();

    const error = await refusalOf(
      buy({ amountUsd: 25, autoTopUp: { thresholdUsd: 5, monthlyLimitUsd } }),
    );

    expect(error.code).toBe("auto_top_up_limit_out_of_range");
    expect(payments.checkoutSessions).toHaveLength(0);
  });

  /** @scenario "Auto top-up is refused while its flag is off" */
  it("refuses auto top-up while its flag is off, and still sells credits without it", async () => {
    const { buy, payments } = world({ autoTopUpReleased: false });

    const error = await refusalOf(
      buy({ amountUsd: 25, autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 } }),
    );
    await buy({ amountUsd: 25 });

    expect(error.code).toBe("auto_top_up_unavailable");
    expect(payments.checkoutSessions).toHaveLength(1);
  });
});
