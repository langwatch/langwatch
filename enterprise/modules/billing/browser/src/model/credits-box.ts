/**
 * What the Credits box, the Add credits dialog and the Usage card say (ADR-250).
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */

import {
  CREDITS_FROM_QUERY_KEY,
  CREDITS_QUERY_KEY,
  CREDITS_SESSION_QUERY_KEY,
  CreditsQueryValue,
} from "@langwatch/enterprise-billing-client";
import {
  CREDIT_EXPIRY_MONTHS,
  CREDIT_MAX_USD,
  CREDIT_MIN_USD,
  creditChargeMinorOf,
  type CreditPlanLabel,
  type CreditPurchaseView,
  type CreditReturnTo,
  Currency,
} from "@langwatch/enterprise-billing-contract";

/** Dollars always with two decimals: "$0.00", "$1,250.50". */
export function formatCreditUsd(usd: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(usd);
}

/** What the card is charged for an amount of dollar credits: "$25.00", or "€25.00" in euros. */
export function formatCreditCharge({
  amountUsd,
  currency,
}: {
  amountUsd: number;
  currency: Currency;
}): string {
  const minor = creditChargeMinorOf({ amountUsd, currency });
  return new Intl.NumberFormat(currency === Currency.EUR ? "en-IE" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

/** "€10 buys $10 of usage" for a euro buyer; nothing for a dollar one. */
export function euroRateNote(currency: Currency): string | null {
  if (currency !== Currency.EUR) return null;
  return `€${CREDIT_MIN_USD} buys $${CREDIT_MIN_USD} of usage`;
}

export const CREDITS_EXPIRY_NOTE = `Credits expire ${CREDIT_EXPIRY_MONTHS} months after purchase.`;
/** Which credits releases are on for the organisation (ADR-252 decision 10). */
export type CreditUses = Readonly<{ strict: boolean; models: boolean }>;

/** What prepaid credits pay for: only the uses whose release flag is on. */
export function creditsPromiseOf({
  strict,
  models,
  autoTopUpOn = false,
}: CreditUses & {
  /** Auto top-up is on or paused: the card is charged again, so never "charged once". */
  autoTopUpOn?: boolean;
}): string {
  const uses = [
    ...(strict ? ["Strict PII checks"] : []),
    ...(models ? ["LangWatch models API calls"] : []),
  ];
  const charged = autoTopUpOn
    ? "with a VAT receipt for every charge"
    : "charged once with a VAT receipt";
  return `Prepaid credits pay for ${uses.join(" and ")} first. From $10, ${charged}.`;
}

export const CREDITS_LAG_NOTE = "Balance updates may lag recent usage";
export const CREDITS_ADMIN_ONLY = "Only admins and Billing members can add credits";
export const CREDITS_STRICT_AFTER_PAYMENT =
  "Strict turns on after payment, paid from these credits.";
export const CREDITS_CANCELLED = "Checkout cancelled. Nothing was charged.";
export const CREDITS_UNREADABLE = "Your credits couldn't be loaded. Your balance is unchanged.";

/** "Your current plan": Pay as you go for usage-billed organisations, else the plan's own name. */
export function creditPlanText({
  planLabel,
  planName,
}: {
  planLabel: CreditPlanLabel;
  planName: string;
}): string {
  if (planLabel === "pay_as_you_go") return "Pay as you go";
  if (planLabel === "free") return "Free";
  return planName;
}

/** "$5,000" or "€5,000": a whole limit in the buyer's currency, the same number in both. */
function wholeAmount({ amount, currency }: { amount: number; currency: Currency }): string {
  const sign = currency === Currency.EUR ? "€" : "$";
  return `${sign}${amount.toLocaleString("en-US")}`;
}

/** "Between $10 and $5,000", or "Between €10 and €5,000" in euros, from the purchase limits. */
export function creditLimitsNote({ currency }: { currency: Currency }): string {
  const min = wholeAmount({ amount: CREDIT_MIN_USD, currency });
  return `Between ${min} and ${wholeAmount({ amount: CREDIT_MAX_USD, currency })}`;
}

/** A custom amount outside the limits, said in words; null when it may be bought. */
export function customAmountError({
  amount,
  currency,
}: {
  amount: number | null;
  currency: Currency;
}): string | null {
  if (amount === null || !Number.isFinite(amount)) {
    return `Enter an amount ${creditLimitsNote({ currency }).toLowerCase()}.`;
  }
  if (amount < CREDIT_MIN_USD) {
    return `The smallest purchase is ${wholeAmount({ amount: CREDIT_MIN_USD, currency })}.`;
  }
  if (amount > CREDIT_MAX_USD) {
    return `The largest purchase is ${wholeAmount({ amount: CREDIT_MAX_USD, currency })}.`;
  }
  return null;
}

export const CREDITS_PAYMENT_RECEIVED = "Payment received";
export const CREDITS_APPEARING_SOON = "Your credits will appear shortly.";
export const CREDITS_PAYMENT_UNCONFIRMED = "Payment not confirmed yet";
export const CREDITS_UNCONFIRMED_DETAIL =
  "We have not confirmed your credits yet. They are added as soon as the payment is confirmed, which for a bank payment can take a few days. If it fails, no credits are added and nothing is charged.";
export const CREDITS_POLL_INTERVAL_MS = 2_000;
export const CREDITS_POLL_WINDOW_MS = 30_000;
const CREDITS_LANDING_SKEW_MS = 5 * 60_000;

/**
 * A paid checkout has landed once the summary holds its purchase: the one its checkout session
 * paid for, or, when the address names none, one made around the moment the page came back.
 * The redirect alone proves nothing; the webhook records the purchase.
 */
export function paidCreditsLanded({
  purchases,
  openedAt,
  checkoutSessionId = null,
}: {
  purchases: readonly CreditPurchaseView[];
  openedAt: number;
  checkoutSessionId?: string | null;
}): boolean {
  if (checkoutSessionId) {
    return purchases.some((purchase) => purchase.checkoutSessionId === checkoutSessionId);
  }
  return purchases.some((purchase) => purchase.purchasedAt >= openedAt - CREDITS_LANDING_SKEW_MS);
}

/** "25", "12.5", "$25" or "€25" typed in a field, as the same number; anything else is null. */
export function parseCustomAmount(typed: string): number | null {
  const trimmed = typed
    .trim()
    .replace(/^[$€]/, "")
    .replaceAll(",", "");
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** What the page's address says about credits: a checkout's answer, or a request to buy. */
export type CreditsAddressState = {
  outcome: "paid" | "cancelled" | null;
  openDialog: boolean;
  returnTo: CreditReturnTo;
  /** The checkout session a paid checkout came back with; null when the address names none. */
  checkoutSessionId: string | null;
};

function outcomeOf(value: string | undefined): CreditsAddressState["outcome"] {
  if (value === CreditsQueryValue.paid) return "paid";
  return value === CreditsQueryValue.cancelled ? "cancelled" : null;
}

export function creditsAddressStateOf(
  query: Readonly<Record<string, string | undefined>>,
): CreditsAddressState {
  const value = query[CREDITS_QUERY_KEY];
  return {
    outcome: outcomeOf(value),
    openDialog: value === CreditsQueryValue.add,
    returnTo: query[CREDITS_FROM_QUERY_KEY] === "data_privacy" ? "data_privacy" : "billing",
    checkoutSessionId: query[CREDITS_SESSION_QUERY_KEY] || null,
  };
}

const PURCHASE_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** One purchase as the history lists it. */
export type CreditPurchaseRow = {
  id: string;
  title: string;
  detail: string;
  value: string;
  /** Spent past use: expired, disputed or refunded money is struck through. */
  struck: boolean;
  chip: { label: string; tone: "neutral" | "bad" } | null;
  /** "Auto top-up" on a purchase auto top-up charged; null on one bought in Add credits. */
  tag: string | null;
};

export function creditPurchaseRow(purchase: CreditPurchaseView): CreditPurchaseRow {
  const bought = `Bought ${PURCHASE_DATE.format(purchase.purchasedAt)}`;
  const expires = PURCHASE_DATE.format(purchase.expiresAt);
  const left = `${formatCreditUsd(purchase.remainingUsd)} of ${formatCreditUsd(purchase.amountUsd)} left`;
  const tag = purchase.source === "auto_top_up" ? "Auto top-up" : null;
  const base = { id: purchase.id, title: bought, value: left, tag };
  switch (purchase.status) {
    case "expired":
      return {
        ...base,
        detail: `Expired ${expires}, ${formatCreditUsd(purchase.remainingUsd)} unused`,
        struck: true,
        chip: { label: "Expired", tone: "neutral" },
      };
    case "disputed":
      return {
        ...base,
        detail: "Payment disputed, this purchase pays for nothing",
        struck: true,
        chip: { label: "Disputed", tone: "bad" },
      };
    case "refunded":
      return {
        ...base,
        detail: "Payment refunded, this purchase pays for nothing",
        struck: true,
        chip: { label: "Refunded", tone: "neutral" },
      };
    case "used":
      return {
        ...base,
        detail: `Used up, would have expired ${expires}`,
        struck: false,
        chip: null,
      };
    case "active":
      return { ...base, detail: `Expires ${expires}`, struck: false, chip: null };
  }
}

/** Newest purchase first, as a history reads. */
export function creditPurchaseRows(purchases: readonly CreditPurchaseView[]): CreditPurchaseRow[] {
  return purchases.toSorted((a, b) => b.purchasedAt - a.purchasedAt).map(creditPurchaseRow);
}
