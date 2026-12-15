import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  creditCheckoutMetadataOf,
  creditCheckoutOf,
  creditExpiryOf,
  creditReturnUrlsOf,
} from "../credit-checkout.rules.ts";

const instant = (iso: string) => Temporal.Instant.from(iso);

describe("creditExpiryOf", () => {
  /** @scenario "A purchase lasts 12 calendar months" */
  it.each([
    ["2026-01-15T10:05:00Z", "2027-01-15T10:05:00Z", 365],
    ["2027-03-01T10:05:00Z", "2028-03-01T10:05:00Z", 366],
  ])("a purchase recorded on %s expires on %s, %i days later", (purchased, expires, days) => {
    const expiresAt = creditExpiryOf({ purchasedAt: instant(purchased) });

    expect(expiresAt.toString()).toBe(expires);
    expect(instant(purchased).until(expiresAt).total({ unit: "days" })).toBe(days);
  });
});

describe("creditCheckoutMetadataOf and creditCheckoutOf", () => {
  it("reads back what the checkout wrote", () => {
    const metadata = creditCheckoutMetadataOf({
      organizationId: "org_acme",
      amountUsdCents: 1000,
      chargedAmountMinor: 850,
      chargedCurrency: "EUR",
      returnTo: "data_privacy",
      purchasedByUserId: "user_ana",
      paysStrict: false,
    });

    expect(creditCheckoutOf(metadata)).toEqual({
      kind: "credits",
      checkout: {
        purpose: "langwatch_credits",
        organizationId: "org_acme",
        amountUsdCents: 1000,
        chargedAmountMinor: 850,
        chargedCurrency: "EUR",
        returnTo: "data_privacy",
        purchasedByUserId: "user_ana",
        paysStrict: false,
      },
    });
  });

  /** @scenario "A checkout says whether its credits may pay for Strict checks" */
  it("reads a checkout opened before paysStrict was written as paying for Strict", () => {
    const metadata = creditCheckoutMetadataOf({
      organizationId: "org_acme",
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      returnTo: "billing",
      paysStrict: true,
    });
    const { paysStrict: _written, ...earlier } = metadata;

    expect(metadata.paysStrict).toBe("true");
    expect(creditCheckoutOf(earlier)).toMatchObject({ checkout: { paysStrict: true } });
    expect(creditCheckoutOf({ ...earlier, paysStrict: "false" })).toMatchObject({
      checkout: { paysStrict: false },
    });
  });

  it("names no purchase for a seat checkout's metadata", () => {
    expect(creditCheckoutOf({ selectedCurrency: "EUR" })).toEqual({ kind: "other" });
    expect(creditCheckoutOf(null)).toEqual({ kind: "other" });
  });

  it("names no purchase when an amount is not a whole positive number", () => {
    const metadata = creditCheckoutMetadataOf({
      organizationId: "org_acme",
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      returnTo: "billing",
      paysStrict: true,
    });

    expect(creditCheckoutOf({ ...metadata, amountUsdCents: "10.5" })).toEqual({ kind: "other" });
    expect(creditCheckoutOf({ ...metadata, chargedAmountMinor: "-1" })).toEqual({
      kind: "other",
    });
  });
});

describe("creditReturnUrlsOf", () => {
  /** @scenario "A paid checkout comes back naming its checkout session" */
  it("returns to Plan & billing with the outcome in the query", () => {
    expect(
      creditReturnUrlsOf({ publicBaseUrl: "https://app.example.test/", returnTo: "billing" }),
    ).toEqual({
      successUrl:
        "https://app.example.test/settings/subscription?credits=paid&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://app.example.test/settings/subscription?credits=cancelled",
    });
  });

  it("returns to Data privacy when the buyer came from there", () => {
    expect(
      creditReturnUrlsOf({ publicBaseUrl: "https://app.example.test", returnTo: "data_privacy" }),
    ).toEqual({
      successUrl:
        "https://app.example.test/settings/data-privacy?credits=paid&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://app.example.test/settings/data-privacy?credits=cancelled",
    });
  });
});
