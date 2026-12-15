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
  strictReleased = true,
  customerCurrency = null,
}: {
  isSaas?: boolean;
  released?: boolean;
  /** release_strict_credits: its purchases pay for Strict checks too (ADR-252 v3). */
  strictReleased?: boolean;
  customerCurrency?: string | null;
} = {}) {
  const customers = MemoryStripeCustomersChannel.create();
  customers.seed({ id: CUSTOMER, currency: customerCurrency });
  const payments = MemoryStripePaymentsChannel.create();
  const customerLookups: string[] = [];
  const checkout = CreditCheckoutService.create({
    availability: {
      isSaas,
      isReleased: async ({ organizationId }) => released && organizationId === ORGANIZATION,
      paysStrict: async ({ organizationId }) => strictReleased && organizationId === ORGANIZATION,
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
        paysStrict: "true",
      },
      successUrl:
        "https://app.example.test/settings/subscription?credits=paid&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://app.example.test/settings/subscription?credits=cancelled",
      clientReferenceId: `credits_${ORGANIZATION}`,
    });
  });

  /** @scenario "A checkout says whether its credits may pay for Strict checks" */
  it("writes that its credits never pay for Strict with only release_model_credits on", async () => {
    const { buy, payments } = world({ strictReleased: false });

    await buy({ amountUsd: 10 });

    expect(payments.checkoutSessions[0]?.request.metadata.paysStrict).toBe("false");
  });

  it("returns to Data privacy when the buyer came from there", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 10, returnTo: "data_privacy" });

    expect(payments.checkoutSessions[0]?.request.successUrl).toBe(
      "https://app.example.test/settings/data-privacy?credits=paid&session_id={CHECKOUT_SESSION_ID}",
    );
  });

  /** @scenario "A euro buyer is charged at 0.85 euro per dollar" */
  it("charges $10 as 850 euro cents for a euro buyer", async () => {
    const { buy, payments } = world();

    await buy({ amountUsd: 10, currency: "EUR" });

    const request = payments.checkoutSessions[0]?.request;
    expect(request?.currency).toBe("eur");
    expect(request?.line.unitAmountMinor).toBe(850);
    expect(request?.metadata).toMatchObject({ amountUsdCents: "1000", chargedAmountMinor: "850" });
  });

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
    expect(request?.line.unitAmountMinor).toBe(850);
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
