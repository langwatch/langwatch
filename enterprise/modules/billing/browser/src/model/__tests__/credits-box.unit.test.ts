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
  } as CreditPurchaseView;
}

describe("creditLimitsNote", () => {
  it("names the smallest and largest purchase from the limits", () => {
    expect(creditLimitsNote()).toBe("Between $10 and $5,000");
  });

  it("is the range the custom amount error quotes", () => {
    expect(customAmountError(null)).toBe(`Enter an amount ${creditLimitsNote().toLowerCase()}.`);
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

  it("is true once a purchase is recorded around the moment the page came back", () => {
    const fresh = purchaseAt(NOW + 3_000);
    expect(paidCreditsLanded({ purchases: [fresh], openedAt: NOW })).toBe(true);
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
