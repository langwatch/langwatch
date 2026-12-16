/**
 * What the Credits box and the Add credits dialog say about auto top-up (ADR-253).
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */

import {
  AUTO_TOP_UP_CONFIRM_DAYS,
  AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD,
  AUTO_TOP_UP_THRESHOLD_MIN_USD,
  type AutoTopUpRequest,
  type AutoTopUpView,
  autoTopUpLimitPrefillUsd,
  autoTopUpRangeOf,
  autoTopUpTermsOf,
  creditChargeMinorOf,
  Currency,
  formatPrice,
} from "@langwatch/enterprise-billing-contract";
import { Temporal } from "@langwatch/time";

import { formatCreditCharge, formatCreditUsd, parseCustomAmount } from "./credits-box.ts";

/** Dollars as the terms write them: "$5", "$25.50", "$50,000". */
function usd(amount: number): string {
  return formatPrice({ cents: Math.round(amount * 100), currency: Currency.USD });
}

function chargeText(charge: AutoTopUpView["charge"]): string | null {
  return charge ? formatPrice({ cents: charge.amountMinor, currency: charge.currency }) : null;
}

/** Stripe names the brand in lower case: "visa" reads "Visa". */
function brandText(brand: string): string {
  if (brand === "amex") return "American Express";
  return brand.charAt(0).toUpperCase() + brand.slice(1);
}

export const AUTO_TOP_UP_LABEL = "Auto top-up";
export const AUTO_TOP_UP_HOW_TO_TURN_ON = "Tick Auto top-up when you add credits to turn it on.";

/** The Auto top-up row on the Credits box. */
export type AutoTopUpRow = {
  state: "On" | "Paused" | "Off";
  tone: "good" | "warning" | "neutral";
  detail: string | null;
  canTurnOff: boolean;
};

/** "Below $5, adds $25 of credits (charged €21.25 + VAT) · up to $100 a month · …". */
function agreementText(view: AutoTopUpView): string {
  const charge = chargeText(view.charge);
  const parts = [
    view.thresholdUsd !== null && view.amountUsd !== null
      ? `Below ${usd(view.thresholdUsd)}, adds ${usd(view.amountUsd)} of credits${charge ? ` (charged ${charge} + VAT)` : ""}`
      : null,
    view.monthlyLimitUsd !== null ? `up to ${usd(view.monthlyLimitUsd)} a month` : null,
    `${usd(view.chargedThisMonthUsd)} used this month`,
    view.card ? `${brandText(view.card.brand)} ending ${view.card.last4}` : null,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

/** Null when it is not offered and was never on: the box does not mention it. */
export function autoTopUpRowOf({
  autoTopUp,
  canBuy,
}: {
  autoTopUp: AutoTopUpView;
  /** Holds subscription:manage: may turn it off, and is told how to turn it on. */
  canBuy: boolean;
}): AutoTopUpRow | null {
  switch (autoTopUp.status) {
    case "on":
    case "paused":
      return {
        state: autoTopUp.status === "on" ? "On" : "Paused",
        tone: autoTopUp.status === "on" ? "good" : "warning",
        detail: agreementText(autoTopUp),
        canTurnOff: canBuy,
      };
    case "never":
    case "off":
      if (!autoTopUp.offered && autoTopUp.status === "never") return null;
      return {
        state: "Off",
        tone: "neutral",
        detail: autoTopUp.offered && canBuy ? AUTO_TOP_UP_HOW_TO_TURN_ON : null,
        canTurnOff: false,
      };
  }
}

/** A notice above the Credits box's rows. */
export type AutoTopUpBanner = {
  status: "info" | "warning" | "error";
  text: string;
  /** The waiting invoice's page, opened in a new tab; only for someone who can buy. */
  action: { label: string; url: string } | null;
};

/** "1 January": the UTC day the view says a reached limit frees up. */
function resetDayOf(resetsAt: number): string {
  return Temporal.Instant.fromEpochMilliseconds(resetsAt)
    .toZonedDateTimeISO("UTC")
    .toLocaleString("en-GB", { day: "numeric", month: "long" });
}

function endedText(view: AutoTopUpView, why: string): string {
  const again = view.offered ? " Add credits with Auto top-up ticked to turn it on again." : "";
  return `Auto top-up is off: ${why}.${again}`;
}

/** Paused, ended by the card or the bank, or stopped by the monthly limit; else none. */
export function autoTopUpBannerOf({
  autoTopUp,
  canBuy,
}: {
  autoTopUp: AutoTopUpView;
  canBuy: boolean;
}): AutoTopUpBanner | null {
  if (autoTopUp.status === "paused") {
    const charge = chargeText(autoTopUp.charge) ?? "";
    return {
      status: "warning",
      text: `Your bank asks you to confirm a ${charge} + VAT top-up. Auto top-up is paused until then.`,
      action:
        canBuy && autoTopUp.confirmUrl
          ? { label: "Confirm payment", url: autoTopUp.confirmUrl }
          : null,
    };
  }
  if (autoTopUp.status === "off" && autoTopUp.endReason === "declined") {
    return { status: "error", text: endedText(autoTopUp, "the card was declined"), action: null };
  }
  if (autoTopUp.status === "off" && autoTopUp.endReason === "not_chargeable") {
    const why = "the top-up could not be charged as agreed, so the card was not tried";
    return { status: "error", text: endedText(autoTopUp, why), action: null };
  }
  if (autoTopUp.status === "off" && autoTopUp.endReason === "not_confirmed") {
    const why = `the payment was not confirmed within ${AUTO_TOP_UP_CONFIRM_DAYS} days`;
    return { status: "error", text: endedText(autoTopUp, why), action: null };
  }
  if (autoTopUp.status === "on" && autoTopUp.limitReached && autoTopUp.limitResetsAt !== null) {
    return {
      status: "info",
      text: `This month's auto top-up limit is reached; top-ups resume on ${resetDayOf(autoTopUp.limitResetsAt)} (UTC).`,
      action: null,
    };
  }
  return null;
}

/** Running low says nothing while auto top-up will add credits before they run out. */
export function showsRunningLow({
  runningLow,
  autoTopUp,
}: {
  runningLow: boolean;
  autoTopUp: AutoTopUpView;
}): boolean {
  // Not offered (the release flag is off), nothing charges, so Running low still warns.
  const willTopUp = autoTopUp.offered && autoTopUp.status === "on" && !autoTopUp.limitReached;
  return runningLow && !willTopUp;
}

/** The dialog's threshold and limit as typed: an error each, or the request to send. */
export function autoTopUpFieldErrorsOf({
  amountUsd,
  threshold,
  monthlyLimit,
}: {
  amountUsd: number;
  threshold: string;
  monthlyLimit: string;
}): { threshold: string | null; monthlyLimit: string | null; request: AutoTopUpRequest | null } {
  const thresholdUsd = parseCustomAmount(threshold) ?? Number.NaN;
  const monthlyLimitUsd = parseCustomAmount(monthlyLimit) ?? Number.NaN;
  const thresholdBad =
    Number.isNaN(thresholdUsd) ||
    autoTopUpRangeOf({ amountUsd, thresholdUsd, monthlyLimitUsd: amountUsd }) !== "in_range";
  // The rule checks the threshold first; asked with the smallest threshold, it judges the limit.
  const limitBad =
    Number.isNaN(monthlyLimitUsd) ||
    autoTopUpRangeOf({
      amountUsd,
      thresholdUsd: AUTO_TOP_UP_THRESHOLD_MIN_USD,
      monthlyLimitUsd,
    }) !== "in_range";
  return {
    threshold: thresholdBad
      ? `Enter an amount from ${usd(AUTO_TOP_UP_THRESHOLD_MIN_USD)} up to ${usd(amountUsd)}.`
      : null,
    monthlyLimit: limitBad
      ? `Enter a monthly limit from ${usd(amountUsd)} up to ${usd(AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD)}.`
      : null,
    request: thresholdBad || limitBad ? null : { thresholdUsd, monthlyLimitUsd },
  };
}

/** The ticked box as the dialog shows it: the limit (prefilled until typed), errors and terms. */
export type AutoTopUpDraft = {
  monthlyLimit: string;
  errors: { threshold: string | null; monthlyLimit: string | null };
  request: AutoTopUpRequest | null;
  /** The wording the buyer agrees to; null while a value is out of range. */
  terms: string | null;
};

export function autoTopUpDraftOf({
  amountUsd,
  currency,
  threshold,
  typedLimit,
}: {
  /** The amount to buy, once it is in range; null while it is not. */
  amountUsd: number | null;
  currency: Currency;
  threshold: string;
  /** Null until the buyer types a limit: until then it follows the amount. */
  typedLimit: string | null;
}): AutoTopUpDraft {
  const monthlyLimit =
    typedLimit ?? String(autoTopUpLimitPrefillUsd({ amountUsd: amountUsd ?? 0 }));
  if (amountUsd === null) {
    return {
      monthlyLimit,
      errors: { threshold: null, monthlyLimit: null },
      request: null,
      terms: null,
    };
  }
  const { request, ...errors } = autoTopUpFieldErrorsOf({ amountUsd, threshold, monthlyLimit });
  const terms = request
    ? autoTopUpTermsOf({
        amountUsd,
        ...request,
        chargedCurrency: currency,
        chargedAmountMinor: creditChargeMinorOf({ amountUsd, currency }),
      })
    : null;
  return { monthlyLimit, errors, request, terms };
}

/** Under the dialog's total: the credits and what they are charged; the terms say the rest. */
export function creditsChargeNote({
  amountUsd,
  currency,
  autoTopUp,
}: {
  amountUsd: number;
  currency: Currency;
  autoTopUp: boolean;
}): string {
  const charge = formatCreditCharge({ amountUsd, currency });
  const when = autoTopUp ? "now" : "once";
  return `Adds ${formatCreditUsd(amountUsd)} of credits, charged ${charge} + VAT ${when}, receipt by email.`;
}

export const AUTO_TOP_UP_TURN_OFF_TITLE = "Turn off auto top-up?";

/** What turning it off does; a paused top-up's waiting payment is cancelled too. */
export function autoTopUpTurnOffText(autoTopUp: AutoTopUpView): string {
  const waiting =
    autoTopUp.status === "paused" ? " The top-up waiting for your bank is cancelled." : "";
  return `Your card will not be charged again automatically. Your balance and credits stay as they are.${waiting}`;
}
