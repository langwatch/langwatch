/**
 * The Credits box's words and the rule that says a paid checkout has landed.
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */
import type { CreditPurchaseView } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import {
  CREDITS_ADMIN_ONLY,
  creditLimitsNote,
  creditPurchaseRow,
  creditsAddressStateOf,
  customAmountError,
  paidCreditsLanded,
} from "../credits-box.ts";

const NOW = Date.UTC(2026, 11, 9, 12);

function purchaseAt(purchasedAt: number): CreditPurchaseView {
  return {
    id: "p-1",
    amountUsd: 25,
    chargedAmountMinor: 2500,
    chargedCurrency: "USD",
    purchasedAt,
    expiresAt: purchasedAt + 365 * 86_400_000,
    remainingUsd: 25,
    status: "active",
    checkoutSessionId: "cs_1",
    source: "purchase",
  } as CreditPurchaseView;
}

describe("creditLimitsNote", () => {
  it("names the smallest and largest purchase from the limits", () => {
    expect(creditLimitsNote({ currency: "USD" })).toBe("Between $10 and $5,000");
  });

  it("names them in euros for a euro buyer", () => {
    expect(creditLimitsNote({ currency: "EUR" })).toBe("Between €10 and €5,000");
  });

  it("is the range the custom amount error quotes", () => {
    expect(customAmountError({ amount: null, currency: "EUR" })).toBe(
      `Enter an amount ${creditLimitsNote({ currency: "EUR" }).toLowerCase()}.`,
    );
  });

  it("names the largest euro purchase", () => {
    expect(customAmountError({ amount: 5001, currency: "EUR" })).toBe(
      "The largest purchase is €5,000.",
    );
  });
});

describe("CREDITS_ADMIN_ONLY", () => {
  it("names admins and Billing members, who both hold subscription:manage", () => {
    expect(CREDITS_ADMIN_ONLY).toBe("Only admins and Billing members can add credits");
  });
});

describe("paidCreditsLanded", () => {
  it("is false while the summary holds no purchase", () => {
    expect(paidCreditsLanded({ purchases: [], openedAt: NOW })).toBe(false);
  });

  it("is false while the newest purchase is from long before the page came back", () => {
    const old = purchaseAt(NOW - 24 * 3_600_000);
    expect(paidCreditsLanded({ purchases: [old], openedAt: NOW })).toBe(false);
  });

  it("without a session in the address, is true once a purchase is recorded around the return", () => {
    const fresh = purchaseAt(NOW + 3_000);
    expect(paidCreditsLanded({ purchases: [fresh], openedAt: NOW })).toBe(true);
  });

  it("waits for the purchase of the checkout session the address names, however old", () => {
    const other = { ...purchaseAt(NOW + 3_000), checkoutSessionId: "cs_other" };
    const mine = { ...purchaseAt(NOW - 3_600_000), checkoutSessionId: "cs_mine" };

    expect(
      paidCreditsLanded({ purchases: [other], openedAt: NOW, checkoutSessionId: "cs_mine" }),
    ).toBe(false);
    expect(
      paidCreditsLanded({ purchases: [other, mine], openedAt: NOW, checkoutSessionId: "cs_mine" }),
    ).toBe(true);
  });
});

describe("creditPurchaseRow", () => {
  /** @scenario "A refunded purchase says it was refunded, not disputed" */
  it("says a refunded purchase was refunded and pays for nothing, struck through", () => {
    const row = creditPurchaseRow({ ...purchaseAt(NOW), remainingUsd: 0, status: "refunded" });

    expect(row).toMatchObject({
      detail: "Payment refunded, this purchase pays for nothing",
      struck: true,
      chip: { label: "Refunded", tone: "neutral" },
    });
  });
});

describe("creditsAddressStateOf", () => {
  it("reads the checkout session a paid checkout came back with", () => {
    expect(creditsAddressStateOf({ credits: "paid", session_id: "cs_mine" })).toMatchObject({
      outcome: "paid",
      checkoutSessionId: "cs_mine",
    });
  });

  it("has no checkout session when the address names none", () => {
    expect(creditsAddressStateOf({ credits: "paid" })).toMatchObject({ checkoutSessionId: null });
  });
});
