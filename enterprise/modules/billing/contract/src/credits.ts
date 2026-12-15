// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Prepaid credits (ADR-250): bought once, spent first on billable Strict PII checks.
 * Money on a purchase is whole US cents; allocation counts nano-USD.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { autoTopUpRequestSchema, autoTopUpViewSchema } from "./credits-auto-top-up.ts";
import { Currency, currencySchema } from "./pricing.ts";

export const CREDIT_MIN_USD = 10;
export const CREDIT_MAX_USD = 5000;
export const CREDIT_EXPIRY_MONTHS = 12;
/** $10 is charged as 8.50 euro, the seat ratio. */
export const CREDIT_EUR_PER_USD = 0.85;
/** At or below this balance the screens say the credits are running low. */
export const CREDIT_RUNNING_LOW_USD = 2;
/** The amounts the Add credits dialog offers before a custom one. */
export const CREDIT_PRESET_USD = [10, 25, 50, 100] as const;
/** The Strict credits release flag; buying and the Credits box also open with the model one. */
export const STRICT_CREDITS_FLAG = "release_strict_credits" as const;
/** 1 cent = 10,000,000 nano-USD. */
export const NANO_USD_PER_CENT = 10_000_000;

/**
 * Who pays for a billable Strict check. `unknown`: the balance could not be read, so the
 * check is never routed to the model for free (ADR-250 decision 8).
 */
export const creditPayerSchema = z.enum(["credits", "monthly_bill", "none", "unknown"]);
export type CreditPayer = z.infer<typeof creditPayerSchema>;

/** Billing's answer to "who pays", with the balance it read; null when the read failed. */
const creditPayerReadSchemaDefinition = z
  .object({ payer: creditPayerSchema, balanceNanoUsd: z.number().int().nonnegative().nullable() })
  .strict();
export interface CreditPayerReadSchema extends Named<typeof creditPayerReadSchemaDefinition> {}
export const creditPayerReadSchema: CreditPayerReadSchema = creditPayerReadSchemaDefinition;
export type CreditPayerRead = z.infer<typeof creditPayerReadSchema>;

/** The release flag for credits paying API calls to LangWatch models (ADR-252); off by default. */
export const MODEL_CREDITS_FLAG = "release_model_credits" as const;

/**
 * Who pays for an API call to LangWatch models (ADR-252 decision 2): a Strict payer, or `licence`
 * off LangWatch Cloud, where no balance is read. `hasPurchased` tells never bought from spent.
 */
const modelCallPayerReadSchemaDefinition = z
  .object({
    payer: z.enum([...creditPayerSchema.options, "licence"]),
    balanceNanoUsd: z.number().int().nonnegative().nullable(),
    hasPurchased: z.boolean(),
  })
  .strict();
export interface ModelCallPayerReadSchema extends Named<
  typeof modelCallPayerReadSchemaDefinition
> {}
export const modelCallPayerReadSchema: ModelCallPayerReadSchema =
  modelCallPayerReadSchemaDefinition;
export type ModelCallPayerRead = z.infer<typeof modelCallPayerReadSchema>;
export type ModelCallPayer = ModelCallPayerRead["payer"];

/** A purchase as the screens show it: still paying, spent, past its 12 months, disputed or refunded. */
export const creditPurchaseStatusSchema = z.enum([
  "active",
  "used",
  "expired",
  "disputed",
  "refunded",
]);
export type CreditPurchaseStatus = z.infer<typeof creditPurchaseStatusSchema>;

/** "Your current plan" on the Credits box: Pay as you go for usage-billed organisations. */
export const creditPlanLabelSchema = z.enum(["pay_as_you_go", "free", "other"]);
export type CreditPlanLabel = z.infer<typeof creditPlanLabelSchema>;

/** Where checkout returns the buyer to. */
export const creditReturnToSchema = z.enum(["billing", "data_privacy"]);
export type CreditReturnTo = z.infer<typeof creditReturnToSchema>;

/** One purchase on the Credits box; times are epoch milliseconds. */
const creditPurchaseViewSchemaDefinition = z
  .object({
    id: z.string(),
    amountUsd: z.number().nonnegative(),
    /** What the card was charged, in the minor unit of `chargedCurrency`. */
    chargedAmountMinor: z.number().int().nonnegative(),
    chargedCurrency: currencySchema,
    purchasedAt: z.number().int(),
    expiresAt: z.number().int(),
    remainingUsd: z.number().nonnegative(),
    status: creditPurchaseStatusSchema,
    /** The checkout that paid for it: a paid checkout comes back naming it. */
    checkoutSessionId: z.string(),
    /** Bought in Add credits, or charged by auto top-up (ADR-253). */
    source: z.enum(["purchase", "auto_top_up"]),
  })
  .strict();
export interface CreditPurchaseViewSchema extends Named<
  typeof creditPurchaseViewSchemaDefinition
> {}
export const creditPurchaseViewSchema: CreditPurchaseViewSchema =
  creditPurchaseViewSchemaDefinition;
export type CreditPurchaseView = z.infer<typeof creditPurchaseViewSchema>;

/** The Credits box on Plan & billing. Dollar amounts have two decimals and never go below 0. */
const creditsSummarySchemaDefinition = z
  .object({
    /** The release flag is on for the organisation and this install is LangWatch Cloud. */
    available: z.boolean(),
    balanceUsd: z.number().nonnegative(),
    runningLow: z.boolean(),
    payer: creditPayerSchema,
    planLabel: creditPlanLabelSchema,
    /** The currency a purchase is charged in, by the Plan & billing currency rule. */
    currency: currencySchema,
    spentFromCreditsThisMonthUsd: z.number().nonnegative(),
    expiringIn30DaysUsd: z.number().nonnegative(),
    purchases: z.array(creditPurchaseViewSchema),
    autoTopUp: autoTopUpViewSchema,
  })
  .strict();
export interface CreditsSummarySchema extends Named<typeof creditsSummarySchemaDefinition> {}
export const creditsSummarySchema: CreditsSummarySchema = creditsSummarySchemaDefinition;
export type CreditsSummary = z.infer<typeof creditsSummarySchema>;

const creditsSummaryInputSchemaDefinition = z.object({ organizationId: z.string().min(1) });
export interface CreditsSummaryInputSchema extends Named<
  typeof creditsSummaryInputSchemaDefinition
> {}
export const creditsSummaryInputSchema: CreditsSummaryInputSchema =
  creditsSummaryInputSchemaDefinition;
export type CreditsSummaryInput = z.infer<typeof creditsSummaryInputSchema>;

/** The limits are checked by billing, so a refusal names them (credit_amount_*), not the schema. */
const creditsBuyInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  amountUsd: z.number().finite(),
  currency: currencySchema.optional(),
  returnTo: creditReturnToSchema.optional(),
  /** Ticked: the card is saved and auto top-up turns on once this purchase is paid (ADR-253). */
  autoTopUp: autoTopUpRequestSchema.optional(),
});
export interface CreditsBuyInputSchema extends Named<typeof creditsBuyInputSchemaDefinition> {}
export const creditsBuyInputSchema: CreditsBuyInputSchema = creditsBuyInputSchemaDefinition;
export type CreditsBuyInput = z.infer<typeof creditsBuyInputSchema>;

/** The Stripe Checkout page the buyer is sent to. */
const creditsCheckoutSchemaDefinition = z.object({ url: z.string() }).strict();
export interface CreditsCheckoutSchema extends Named<typeof creditsCheckoutSchemaDefinition> {}
export const creditsCheckoutSchema: CreditsCheckoutSchema = creditsCheckoutSchemaDefinition;
export type CreditsCheckout = z.infer<typeof creditsCheckoutSchema>;

/** A dollar amount in whole cents, rounded half away from zero. */
export function creditAmountCentsOf({ amountUsd }: { amountUsd: number }): number {
  return Math.round(amountUsd * 100);
}

/**
 * What the card is charged, in the currency's minor unit: the cents for USD, and
 * round(cents * 0.85) euro cents for EUR, in integers so $10 is exactly 850.
 */
export function creditChargeMinorOf({
  amountUsd,
  currency,
}: {
  amountUsd: number;
  currency: Currency;
}): number {
  const cents = creditAmountCentsOf({ amountUsd });
  if (currency === Currency.USD) return cents;
  return Math.round((cents * Math.round(CREDIT_EUR_PER_USD * 100)) / 100);
}
