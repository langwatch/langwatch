/**
 * The currency a usage price is quoted in, and that price in it. Display only: the charge follows
 * the Stripe subscription (ADR-201 decision 11).
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */
import { GROWTH_USAGE_EUR_PER_USD, parseGrowthSeatPlanType } from "./growth-seat-event.ts";
import type { Currency } from "./pricing.ts";

/** "loading" while the first read is in flight, "unknown" once it failed with no answer. */
export type UsageCurrencyReading = Currency | "loading" | "unknown";

type Read<Data> = Readonly<{ isLoading?: boolean; data?: Data | undefined }>;

type PlanRead = Readonly<{
  /** Whether this reader may read the organization's plan. */
  mayReadPlan: boolean;
  plan: Read<{ type: string }>;
}>;

/** Whether the subscription names no currency, so the reader's own is asked for. */
export function needsDetectedCurrency({ mayReadPlan, plan }: PlanRead): boolean {
  if (!mayReadPlan) return true;
  return plan.data !== undefined && !parseGrowthSeatPlanType(plan.data.type);
}

/** The subscription's currency, else the one the plans page detects for the reader. */
export function usageCurrencyOf({
  detected,
  ...read
}: PlanRead & { detected: Read<{ currency: Currency }> }): UsageCurrencyReading {
  const asked = needsDetectedCurrency(read) ? detected : read.plan;
  if (!asked.data) return asked.isLoading ? "loading" : "unknown";
  if ("currency" in asked.data) return asked.data.currency;
  return parseGrowthSeatPlanType(asked.data.type)?.currency ?? "unknown";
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
