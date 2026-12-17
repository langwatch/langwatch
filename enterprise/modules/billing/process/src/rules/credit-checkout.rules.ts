// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The prepaid credits checkout's metadata, return addresses and expiry (ADR-250). The checkout
 * writes the metadata and the paid webhook reads it back, so both sides use this one shape.
 */
import {
  CREDIT_EXPIRY_MONTHS,
  creditReturnToSchema,
  currencySchema,
  type CreditReturnTo,
  type Currency,
} from "@langwatch/enterprise-billing-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

/** Names a checkout as a credits purchase; any other session is not ours to record. */
export const CREDIT_CHECKOUT_PURPOSE = "langwatch_credits" as const;

/** The query value the screens read after checkout returns: `?credits=paid` or `cancelled`. */
export const CREDIT_RETURN_QUERY = "credits" as const;
/** Stripe fills in the paid checkout's session, so the page waits for that purchase. */
export const CREDIT_SESSION_QUERY = "session_id" as const;

const centsText = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number);

const creditCheckoutMetadataSchema = z.object({
  purpose: z.literal(CREDIT_CHECKOUT_PURPOSE),
  organizationId: z.string().min(1),
  amountUsdCents: centsText,
  chargedAmountMinor: centsText,
  chargedCurrency: currencySchema,
  returnTo: creditReturnToSchema,
  purchasedByUserId: z.string().min(1).optional(),
  /** Set when auto top-up was ticked (ADR-253): the paid checkout records the agreement. */
  autoTopUpThresholdUsdCents: centsText.optional(),
  autoTopUpMonthlyLimitUsdCents: centsText.optional(),
  autoTopUpTermsVersion: z.string().min(1).optional(),
});
export type CreditCheckoutMetadata = z.infer<typeof creditCheckoutMetadataSchema>;

/** The metadata a credits checkout carries on its session, payment and invoice. */
export function creditCheckoutMetadataOf({
  organizationId,
  amountUsdCents,
  chargedAmountMinor,
  chargedCurrency,
  returnTo,
  purchasedByUserId,
  autoTopUp,
}: {
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  returnTo: CreditReturnTo;
  purchasedByUserId?: string;
  autoTopUp?: { thresholdUsdCents: number; monthlyLimitUsdCents: number; termsVersion: string };
}): Record<string, string> {
  return {
    purpose: CREDIT_CHECKOUT_PURPOSE,
    organizationId,
    amountUsdCents: String(amountUsdCents),
    chargedAmountMinor: String(chargedAmountMinor),
    chargedCurrency,
    returnTo,
    ...(purchasedByUserId ? { purchasedByUserId } : {}),
    ...(autoTopUp
      ? {
          autoTopUpThresholdUsdCents: String(autoTopUp.thresholdUsdCents),
          autoTopUpMonthlyLimitUsdCents: String(autoTopUp.monthlyLimitUsdCents),
          autoTopUpTermsVersion: autoTopUp.termsVersion,
        }
      : {}),
  };
}

/** Whether a session's metadata names a credits purchase: `other` for every other session. */
export type CreditCheckoutReading =
  | Readonly<{ kind: "credits"; checkout: CreditCheckoutMetadata }>
  | Readonly<{ kind: "other" }>;

export function creditCheckoutOf(
  metadata: Readonly<Record<string, string>> | null | undefined,
): CreditCheckoutReading {
  if (metadata?.purpose !== CREDIT_CHECKOUT_PURPOSE) return { kind: "other" };
  const parsed = creditCheckoutMetadataSchema.safeParse(metadata);
  return parsed.success ? { kind: "credits", checkout: parsed.data } : { kind: "other" };
}

const RETURN_PATHS: Readonly<Record<CreditReturnTo, string>> = {
  billing: "/settings/subscription",
  data_privacy: "/settings/data-privacy",
};

/** The page credits are bought from or returned to: Plan & billing or Data privacy. */
export function creditPageUrlOf({
  publicBaseUrl,
  returnTo,
}: {
  publicBaseUrl: string;
  returnTo: CreditReturnTo;
}): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}${RETURN_PATHS[returnTo]}`;
}

/** Where checkout sends the buyer back: the page they came from, paid or cancelled. */
export function creditReturnUrlsOf({
  publicBaseUrl,
  returnTo,
}: {
  publicBaseUrl: string;
  returnTo: CreditReturnTo;
}): { successUrl: string; cancelUrl: string } {
  const page = creditPageUrlOf({ publicBaseUrl, returnTo });
  return {
    successUrl: `${page}?${CREDIT_RETURN_QUERY}=paid&${CREDIT_SESSION_QUERY}={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${page}?${CREDIT_RETURN_QUERY}=cancelled`,
  };
}

/** A purchase stops counting 12 calendar months after we recorded it, read in UTC. */
export function creditExpiryOf({ purchasedAt }: { purchasedAt: Instant }): Instant {
  return purchasedAt.toZonedDateTimeISO("UTC").add({ months: CREDIT_EXPIRY_MONTHS }).toInstant();
}

/** "$10.00", or "$10.00 (EUR 10.00 charged)" when charged in another currency: an ops alert's amount. */
export function creditAlertAmountOf({
  amountUsdCents,
  chargedAmountMinor,
  chargedCurrency,
}: {
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: string;
}): string {
  const usd = `$${(amountUsdCents / 100).toFixed(2)}`;
  if (chargedCurrency.toUpperCase() === "USD") return usd;
  return `${usd} (${chargedCurrency.toUpperCase()} ${(chargedAmountMinor / 100).toFixed(2)} charged)`;
}
