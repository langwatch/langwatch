// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Auto top-up's pure parts (ADR-253): the invoice metadata a charge carries and its webhook reads
 * back, the UTC month and day the limits count in, and the Credits box's view of an agreement.
 */
import { type AutoTopUpView, currencySchema } from "@langwatch/enterprise-billing-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
} from "../repositories/credit-auto-top-up.repository.ts";
import type { CreditPurchaseState } from "../repositories/credit-purchase.repository.ts";

/** Names an invoice as an auto top-up's; any other invoice is not ours to record. */
const AUTO_TOP_UP_INVOICE_PURPOSE = "langwatch_credits_auto_top_up" as const;

/** What the invoice's line and receipt say. */
export const AUTO_TOP_UP_LINE_NAME = "LangWatch credits (auto top-up)";

const centsText = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number);

const autoTopUpInvoiceMetadataSchema = z.object({
  purpose: z.literal(AUTO_TOP_UP_INVOICE_PURPOSE),
  organizationId: z.string().min(1),
  agreementId: z.string().min(1),
  attemptId: z.string().min(1),
  amountUsdCents: centsText,
  chargedAmountMinor: centsText,
  chargedCurrency: currencySchema,
});
type AutoTopUpInvoiceMetadata = z.infer<typeof autoTopUpInvoiceMetadataSchema>;

export function autoTopUpInvoiceMetadataOf({
  attempt,
}: {
  attempt: AutoTopUpAttemptRecord;
}): Record<string, string> {
  return {
    purpose: AUTO_TOP_UP_INVOICE_PURPOSE,
    organizationId: attempt.organizationId,
    agreementId: attempt.agreementId,
    attemptId: attempt.id,
    amountUsdCents: String(attempt.amountUsdCents),
    chargedAmountMinor: String(attempt.chargedAmountMinor),
    chargedCurrency: attempt.chargedCurrency,
  };
}

/** An invoice's metadata read back: an auto top-up's, unreadable, or someone else's. */
export function autoTopUpInvoiceOf(
  metadata: Readonly<Record<string, string>> | null | undefined,
):
  | Readonly<{ kind: "auto_top_up"; invoice: AutoTopUpInvoiceMetadata }>
  | Readonly<{ kind: "unreadable" }>
  | Readonly<{ kind: "other" }> {
  if (metadata?.purpose !== AUTO_TOP_UP_INVOICE_PURPOSE) return { kind: "other" };
  const parsed = autoTopUpInvoiceMetadataSchema.safeParse(metadata);
  return parsed.success ? { kind: "auto_top_up", invoice: parsed.data } : { kind: "unreadable" };
}

/** "2026-12": the UTC month an instant falls in, the monthly limit's unit. */
export function utcMonthOf({ at }: { at: Instant }): string {
  return at.toZonedDateTimeISO("UTC").toPlainDate().toPlainYearMonth().toString();
}

export function utcMonthStartOf({ at }: { at: Instant }): Instant {
  const date = at.toZonedDateTimeISO("UTC").toPlainDate();
  return date.with({ day: 1 }).toZonedDateTime("UTC").toInstant();
}

export function utcDayStartOf({ at }: { at: Instant }): Instant {
  return at.toZonedDateTimeISO("UTC").toPlainDate().toZonedDateTime("UTC").toInstant();
}

/** The 1st of the next UTC month, when a reached limit frees up again. */
export function nextUtcMonthStartOf({ at }: { at: Instant }): Instant {
  return utcMonthStartOf({ at }).toZonedDateTimeISO("UTC").add({ months: 1 }).toInstant();
}

/** The attempt statuses that hold money in flight: they count in the month now. */
export const IN_FLIGHT_ATTEMPT_STATUSES = ["claimed", "charging", "needs_confirmation"] as const;
const IN_FLIGHT: ReadonlySet<string> = new Set(IN_FLIGHT_ATTEMPT_STATUSES);

/** An attempt still in flight: it may yet add credit, so it counts in the month now. */
function inFlight({ attempt }: { attempt: AutoTopUpAttemptRecord }): boolean {
  return IN_FLIGHT.has(attempt.status);
}

/** Stripe would add a balance the customer owes to the top-up: refused, the card never tried. */
export const AUTO_TOP_UP_BALANCE_OWED = "customer_balance_debit";
const NOT_CHARGEABLE_CODES: ReadonlySet<string> = new Set([
  AUTO_TOP_UP_BALANCE_OWED,
  "customer_tax_location_invalid",
]);

/** Why a refused top-up ends its agreement: the card declined it, or it was never tried. */
export function declineReasonOf({
  failureCode,
}: {
  failureCode: string | null;
}): "declined" | "not_chargeable" {
  return failureCode !== null && NOT_CHARGEABLE_CODES.has(failureCode)
    ? "not_chargeable"
    : "declined";
}

/** Marks an attempt withdrawn before any charge: a racing check had topped up already. */
export const AUTO_TOP_UP_WITHDRAWN = "withdrawn";

/** Whether an attempt counts toward the day's five: every one but a withdrawn claim. */
export function countsTowardDayOf({ attempt }: { attempt: AutoTopUpAttemptRecord }): boolean {
  return attempt.failureCode !== AUTO_TOP_UP_WITHDRAWN;
}

/**
 * The credit auto top-up added or is adding this UTC month, in US cents, before tax. A paid
 * top-up counts in the month its credit landed, as the terms promise, not the month it started.
 */
export function chargedThisMonthCentsOf({
  attempts,
  agreementIds,
  at,
}: {
  attempts: readonly AutoTopUpAttemptRecord[];
  agreementIds?: ReadonlySet<string>;
  at: Instant;
}): number {
  const start = utcMonthStartOf({ at }).epochMilliseconds;
  const counts = (attempt: AutoTopUpAttemptRecord) =>
    inFlight({ attempt }) ||
    (attempt.status === "paid" &&
      (attempt.settledAt ?? attempt.startedAt).epochMilliseconds >= start);
  return attempts
    .filter(
      (attempt) =>
        counts(attempt) && (agreementIds === undefined || agreementIds.has(attempt.agreementId)),
    )
    .reduce((sum, attempt) => sum + attempt.amountUsdCents, 0);
}

/** Whether one more top-up would take this month past the agreement's limit. */
export function limitReachedOf({
  agreement,
  chargedThisMonthCents,
}: {
  agreement: Pick<AutoTopUpAgreementRecord, "amountUsdCents" | "monthlyLimitUsdCents">;
  chargedThisMonthCents: number;
}): boolean {
  return chargedThisMonthCents + agreement.amountUsdCents > agreement.monthlyLimitUsdCents;
}

const usdOf = (cents: number): number => Math.round(cents) / 100;

/** The Credits box's auto top-up from the newest agreement and this month's attempts. */
export function autoTopUpViewOf({
  offered,
  agreements,
  attempts,
  at,
}: {
  offered: boolean;
  /** Newest first. */
  agreements: readonly AutoTopUpAgreementRecord[];
  attempts: readonly AutoTopUpAttemptRecord[];
  at: Instant;
}): AutoTopUpView {
  const agreement = agreements[0];
  // Only the agreement now on counts, exactly as the limit check in the service does.
  const chargedThisMonthCents = chargedThisMonthCentsOf({
    attempts,
    at,
    ...(agreement ? { agreementIds: new Set([agreement.id]) } : {}),
  });
  if (!agreement) {
    return {
      offered,
      status: "never",
      amountUsd: null,
      charge: null,
      thresholdUsd: null,
      monthlyLimitUsd: null,
      chargedThisMonthUsd: usdOf(chargedThisMonthCents),
      limitReached: false,
      limitResetsAt: null,
      card: null,
      endReason: null,
      endedAt: null,
      confirmUrl: null,
    };
  }
  const status = agreement.status === "ended" ? "off" : agreement.status;
  const limitReached = status === "on" && limitReachedOf({ agreement, chargedThisMonthCents });
  const waiting = attempts.find(
    (attempt) =>
      attempt.id === agreement.inFlightAttemptId && attempt.status === "needs_confirmation",
  );
  return {
    offered,
    status,
    amountUsd: usdOf(agreement.amountUsdCents),
    charge: { currency: agreement.chargedCurrency, amountMinor: agreement.chargedAmountMinor },
    thresholdUsd: usdOf(agreement.thresholdUsdCents),
    monthlyLimitUsd: usdOf(agreement.monthlyLimitUsdCents),
    chargedThisMonthUsd: usdOf(chargedThisMonthCents),
    limitReached,
    limitResetsAt: limitReached ? nextUtcMonthStartOf({ at }).epochMilliseconds : null,
    card: { brand: agreement.cardBrand, last4: agreement.cardLast4 },
    endReason: agreement.endReason,
    endedAt: agreement.endedAt?.epochMilliseconds ?? null,
    confirmUrl: status === "paused" ? (waiting?.confirmUrl ?? null) : null,
  };
}

/** "1 January 2027": a UTC date as the emails say it. */
export function emailDateOf({ at }: { at: Instant }): string {
  return at.toZonedDateTimeISO("UTC").toPlainDate().toLocaleString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Whether a purchase's payment was reversed: refunded or charged back ends what it bought. */
export type PurchaseReversal = "refunded" | "disputed" | "none";

export function purchaseReversalOf({ state }: { state: CreditPurchaseState }): PurchaseReversal {
  if (state === "refunded_by_stripe") return "refunded";
  return state === "disputed" ? "disputed" : "none";
}

/** The reversal stamped first: a refunded payment charged back later still ended as refunded. */
export function firstReversalOf({
  state,
  refundedAt,
  disputedAt,
}: {
  state: CreditPurchaseState;
  refundedAt: Instant | null;
  disputedAt: Instant | null;
}): PurchaseReversal {
  const now = purchaseReversalOf({ state });
  if (now === "none" || !refundedAt || !disputedAt) return now;
  return refundedAt.epochMilliseconds <= disputedAt.epochMilliseconds ? "refunded" : "disputed";
}
