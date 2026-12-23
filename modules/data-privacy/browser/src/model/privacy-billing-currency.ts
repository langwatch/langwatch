/**
 * The currency Strict's price is quoted in: the subscription's, which its Growth plan type names
 * and billing reads at Stripe for any other paid plan.
 * Display only; the charge follows the Stripe subscription (ADR-201 decision 11).
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import { parseGrowthSeatPlanType, PlanTypes } from "@langwatch/enterprise-billing-contract";

import type { PrivacyBillingCurrency, PrivacyBillingCurrencyReading } from "./data-privacy-host.ts";

/** On Cloud, for a reader who may view the organization's plan. */
export function mayReadSubscriptionPlan({
  isSaaS,
  organizationId,
  canViewOrganization,
}: {
  isSaaS: boolean;
  organizationId: string | undefined;
  canViewOrganization: boolean;
}): boolean {
  return isSaaS && !!organizationId && canViewOrganization;
}

type Reading<Data> = { isLoading?: boolean; data: Data | undefined };

/** The Growth plans name their currency and a free one is not billed; any other is asked for. */
export function isBilledCurrencyAsked({
  mayRead,
  planType,
}: {
  mayRead: boolean;
  planType: string | undefined;
}): boolean {
  return (
    mayRead &&
    planType !== undefined &&
    planType !== PlanTypes.FREE &&
    !parseGrowthSeatPlanType(planType)
  );
}

/**
 * The plan's or billing's currency, dollars when neither names one; "loading" while a first read
 * is in flight, "unknown" once it failed. A refresh that fails keeps the last answer, so a passing
 * read error never takes the price away.
 */
export function billingCurrencyOf({
  mayRead,
  plan,
  billed,
}: {
  mayRead: boolean;
  plan: Reading<{ type: string }>;
  billed: Reading<{ currency: PrivacyBillingCurrency | null }>;
}): PrivacyBillingCurrencyReading {
  if (!mayRead) return "USD";
  if (!plan.data) return plan.isLoading ? "loading" : "unknown";
  const { type: planType } = plan.data;
  if (!isBilledCurrencyAsked({ mayRead, planType })) {
    return parseGrowthSeatPlanType(planType)?.currency ?? "USD";
  }
  if (!billed.data) return billed.isLoading ? "loading" : "unknown";
  return billed.data.currency ?? "USD";
}
