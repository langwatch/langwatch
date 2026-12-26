/**
 * The currency a usage price is quoted in, and that price in it. Display only: the charge follows
 * the Stripe subscription (ADR-201 decision 11).
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */
import { GROWTH_USAGE_EUR_PER_USD, parseGrowthSeatPlanType } from "./growth-seat-event.ts";
import { PlanTypes } from "./plan-types.ts";
import type { Currency } from "./pricing.ts";

/** "loading" while the first read is in flight, "unknown" once it failed with no answer. */
export type UsageCurrencyReading = Currency | "loading" | "unknown";

type Read<Data> = Readonly<{ isLoading?: boolean; data?: Data | undefined }>;

type PlanRead = Readonly<{
  /** Whether this reader may read the organization's plan. */
  mayReadPlan: boolean;
  plan: Read<{ type: string }>;
}>;

type BilledRead = PlanRead &
  Readonly<{
    /** Billing's answer; null when it knows no currency. */
    billed: Read<{ currency: Currency | null }>;
  }>;

/** A Growth plan names its currency and a free one is not billed; any other is asked at billing. */
export function needsBilledCurrency({ mayReadPlan, plan }: PlanRead): boolean {
  const type = plan.data?.type;
  if (!mayReadPlan || type === undefined) return false;
  return type !== PlanTypes.FREE && !parseGrowthSeatPlanType(type);
}

/** Whether no subscription names a currency, so the reader's own is asked for. */
export function needsDetectedCurrency({ billed, ...read }: BilledRead): boolean {
  if (!read.mayReadPlan || read.plan.data?.type === PlanTypes.FREE) return true;
  return needsBilledCurrency(read) && billed.data?.currency === null;
}

/**
 * The subscription's currency, else the one the plans page detects for the reader. A refresh that
 * fails keeps the last answer.
 */
export function usageCurrencyOf({
  detected,
  ...read
}: BilledRead & { detected: Read<{ currency: Currency }> }): UsageCurrencyReading {
  if (needsDetectedCurrency(read)) return currencyIn(detected);
  if (needsBilledCurrency(read)) return currencyIn(read.billed);
  const { data, isLoading } = read.plan;
  return currencyIn({ isLoading, data: data && parseGrowthSeatPlanType(data.type) });
}

function currencyIn({
  isLoading,
  data,
}: Read<{ currency: Currency | null } | null>): UsageCurrencyReading {
  return data?.currency ?? (isLoading ? "loading" : "unknown");
}

/** "$0.50", or "€0.425" for the same usage on a euro subscription. */
export function usagePriceIn({ usd, currency }: { usd: number; currency: Currency }): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(currency === "EUR" ? usd * GROWTH_USAGE_EUR_PER_USD : usd);
}
