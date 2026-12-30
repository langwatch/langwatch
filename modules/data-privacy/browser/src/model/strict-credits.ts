/**
 * Who pays for Strict, as the Data Privacy screen words it (ADR-250): credits first, then the
 * monthly bill for usage-billed organisations; at $0 with neither, Strict waits for credits.
 * Spec: modules/data-privacy/specs/strict-credits-screens.feature
 */

/**
 * `not-shown`: release flag off, not Cloud, not read yet, or billing's payer unknown: today's
 * words. `monthly-bill`: usage-billed at $0, today's words too. `failed`: the summary read
 * failed, so Strict waits and the page says so.
 */
export type PrivacyStrictCredits =
  | { kind: "not-shown" }
  | { kind: "monthly-bill" }
  | { kind: "credits"; balanceUsd: number; usageBilled: boolean }
  | { kind: "empty" }
  | { kind: "failed" };

export const NOT_SHOWN_CREDITS: PrivacyStrictCredits = { kind: "not-shown" };
export const FAILED_CREDITS: PrivacyStrictCredits = { kind: "failed" };

/** Billing's payer and balance, as its credits summary answers them. */
export function strictCreditsOf({
  available,
  payer,
  balanceUsd,
  usageBilled,
}: {
  available: boolean;
  payer: "credits" | "monthly_bill" | "none" | "unknown";
  balanceUsd: number;
  usageBilled: boolean;
}): PrivacyStrictCredits {
  if (!available) return NOT_SHOWN_CREDITS;
  switch (payer) {
    case "credits":
      return { kind: "credits", balanceUsd, usageBilled };
    case "monthly_bill":
      return { kind: "monthly-bill" };
    case "none":
      return { kind: "empty" };
    case "unknown":
      return NOT_SHOWN_CREDITS;
  }
}

export function formatBalanceUsd(usd: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(usd);
}

/** The sentence the Turn on Strict dialog adds for who pays; null keeps today's words. */
export function strictPayerSentence(credits: PrivacyStrictCredits): string | null {
  switch (credits.kind) {
    case "credits":
      return credits.usageBilled
        ? `Credits are used first (${formatBalanceUsd(credits.balanceUsd)} left), then your monthly bill.`
        : `Paid from your credits (${formatBalanceUsd(credits.balanceUsd)} left).`;
    case "empty":
      return `It is paid from your credits, and your balance is ${formatBalanceUsd(0)}.`;
    case "monthly-bill":
    case "not-shown":
    case "failed":
      return null;
  }
}

/** The Strict card's chip while credits pay for it. */
export function strictCreditsChip(credits: PrivacyStrictCredits): string | null {
  if (credits.kind !== "credits") return null;
  return `Paid from credits, ${formatBalanceUsd(credits.balanceUsd)} left`;
}

export const CREDITS_RAN_OUT = "Credits ran out. Strict is back on the basic check.";
export const CREDITS_UNREADABLE =
  "We couldn't read your credit balance, so Strict stays as it is. Try again in a moment.";
export const CREDITS_LANDING =
  "Payment received. Your credits will appear shortly; check again in a moment.";
export const CREDITS_CHECKOUT_CANCELLED = "Checkout cancelled. Nothing was charged.";
export const STRICT_ON_FROM_CREDITS = "Strict is on, paid from credits";
