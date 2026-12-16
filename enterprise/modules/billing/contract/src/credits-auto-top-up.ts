// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Auto top-up of prepaid credits (ADR-253): when billable spend leaves the balance under a
 * threshold, the card saved at the purchase is charged the same amount plus tax.
 * Spec: enterprise/modules/billing/specs/credits-auto-top-up.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { Currency, currencySchema, formatPrice } from "./pricing.ts";

/** The auto top-up release flag; off by default. */
export const AUTO_TOP_UP_FLAG = "release_credits_auto_topup" as const;
/** The smallest threshold, and the one the dialog prefills. */
export const AUTO_TOP_UP_THRESHOLD_MIN_USD = 5;
/** The prefilled monthly limit is the larger of this and twice the amount. */
export const AUTO_TOP_UP_MONTHLY_LIMIT_PREFILL_USD = 100;
export const AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD = 50_000;
/** At most this many auto top-ups per organisation in one UTC day. */
export const AUTO_TOP_UP_DAILY_MAX = 5;
/** A top-up waiting for the cardholder is voided, and auto top-up turned off, after this. */
export const AUTO_TOP_UP_CONFIRM_DAYS = 7;
/** The version of the wording shown beside the box; stored with each agreement. */
export const AUTO_TOP_UP_TERMS_VERSION = "2026-12-16";

/** The monthly limit the dialog prefills for an amount: max($100, 2 x amount). */
export function autoTopUpLimitPrefillUsd({ amountUsd }: { amountUsd: number }): number {
  return Math.max(AUTO_TOP_UP_MONTHLY_LIMIT_PREFILL_USD, amountUsd * 2);
}

/** Whether a requested auto top-up's threshold and limit are in range, or which one is not. */
export function autoTopUpRangeOf({
  amountUsd,
  thresholdUsd,
  monthlyLimitUsd,
}: {
  amountUsd: number;
  thresholdUsd: number;
  monthlyLimitUsd: number;
}): "in_range" | "threshold_out_of_range" | "limit_out_of_range" {
  if (thresholdUsd < AUTO_TOP_UP_THRESHOLD_MIN_USD || thresholdUsd > amountUsd) {
    return "threshold_out_of_range";
  }
  if (monthlyLimitUsd < amountUsd || monthlyLimitUsd > AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD) {
    return "limit_out_of_range";
  }
  return "in_range";
}

const usd = (amount: number): string =>
  formatPrice({ cents: Math.round(amount * 100), currency: Currency.USD });

/**
 * The exact wording shown beside the box and above Pay, kept with the agreement (Visa's stored
 * credential terms). The charge is in the card's currency; the credit, threshold and limit in dollars.
 */
export function autoTopUpTermsOf({
  amountUsd,
  thresholdUsd,
  monthlyLimitUsd,
  chargedCurrency,
  chargedAmountMinor,
}: {
  amountUsd: number;
  thresholdUsd: number;
  monthlyLimitUsd: number;
  chargedCurrency: Currency;
  chargedAmountMinor: number;
}): string {
  const charge = formatPrice({ cents: chargedAmountMinor, currency: chargedCurrency });
  return (
    `Auto top-up: when your balance falls below ${usd(thresholdUsd)}, LangWatch charges the ` +
    `card you pay with ${charge} + VAT for ${usd(amountUsd)} of credits, up to ` +
    `${usd(monthlyLimitUsd)} of credits a month (UTC). Credits expire 12 months after each ` +
    `top-up. Turn it off any time on Plan & billing.`
  );
}

/** What the buyer ticked: the threshold and the monthly limit; the amount is the purchase's. */
const autoTopUpRequestSchemaDefinition = z.object({
  thresholdUsd: z.number().finite(),
  monthlyLimitUsd: z.number().finite(),
});
export interface AutoTopUpRequestSchema extends Named<typeof autoTopUpRequestSchemaDefinition> {}
export const autoTopUpRequestSchema: AutoTopUpRequestSchema = autoTopUpRequestSchemaDefinition;
export type AutoTopUpRequest = z.infer<typeof autoTopUpRequestSchema>;

/** `never`: no agreement yet; `paused`: a top-up waits for the cardholder to confirm it. */
export const autoTopUpStatusSchema = z.enum(["never", "on", "paused", "off"]);
export type AutoTopUpStatus = z.infer<typeof autoTopUpStatusSchema>;

/** Why an agreement ended. */
export const autoTopUpEndReasonSchema = z.enum([
  "turned_off",
  "declined",
  "not_chargeable",
  "not_confirmed",
  "disputed",
  "refunded",
  "replaced",
]);
export type AutoTopUpEndReason = z.infer<typeof autoTopUpEndReasonSchema>;

/** Auto top-up on the Credits box; dollar amounts have two decimals; times are epoch ms. */
const autoTopUpViewSchemaDefinition = z
  .object({
    /** The release flag is on: the Add credits dialog offers the box. */
    offered: z.boolean(),
    status: autoTopUpStatusSchema,
    amountUsd: z.number().nonnegative().nullable(),
    /** What each top-up charges before tax, in the card's currency. */
    charge: z
      .object({ currency: currencySchema, amountMinor: z.number().int().nonnegative() })
      .strict()
      .nullable(),
    thresholdUsd: z.number().nonnegative().nullable(),
    monthlyLimitUsd: z.number().nonnegative().nullable(),
    /** Credits auto top-up added this UTC month, before tax; counts toward the limit. */
    chargedThisMonthUsd: z.number().nonnegative(),
    /** On, and the next top-up would pass the monthly limit: none until the 1st (UTC). */
    limitReached: z.boolean(),
    /** While the limit is reached: the 1st of the month after the one this view was read in. */
    limitResetsAt: z.number().int().nullable(),
    card: z.object({ brand: z.string(), last4: z.string() }).strict().nullable(),
    endReason: autoTopUpEndReasonSchema.nullable(),
    endedAt: z.number().int().nullable(),
    /** The waiting invoice's page while paused, where the cardholder confirms the payment. */
    confirmUrl: z.string().nullable(),
  })
  .strict();
export interface AutoTopUpViewSchema extends Named<typeof autoTopUpViewSchemaDefinition> {}
export const autoTopUpViewSchema: AutoTopUpViewSchema = autoTopUpViewSchemaDefinition;
export type AutoTopUpView = z.infer<typeof autoTopUpViewSchema>;

const autoTopUpTurnOffInputSchemaDefinition = z.object({ organizationId: z.string().min(1) });
export interface AutoTopUpTurnOffInputSchema extends Named<
  typeof autoTopUpTurnOffInputSchemaDefinition
> {}
export const autoTopUpTurnOffInputSchema: AutoTopUpTurnOffInputSchema =
  autoTopUpTurnOffInputSchemaDefinition;

const autoTopUpTurnOffResultSchemaDefinition = z.object({ status: autoTopUpStatusSchema }).strict();
export interface AutoTopUpTurnOffResultSchema extends Named<
  typeof autoTopUpTurnOffResultSchemaDefinition
> {}
export const autoTopUpTurnOffResultSchema: AutoTopUpTurnOffResultSchema =
  autoTopUpTurnOffResultSchemaDefinition;
export type AutoTopUpTurnOffResult = z.infer<typeof autoTopUpTurnOffResultSchema>;
