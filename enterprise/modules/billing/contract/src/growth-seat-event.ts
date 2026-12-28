import { GROWTH_INCLUDED_RETENTION_DAYS } from "@langwatch/data-retention-contract";
import type { Named } from "@langwatch/module";
import { Temporal } from "@langwatch/time";
import { z } from "zod";

import { InvalidSeatCountError } from "./billing.errors.ts";
import { GROWTH_SEAT_PLAN_TYPES, PlanTypes } from "./plan-types.ts";
import type { Currency } from "./pricing.ts";
import type {
  StripeEnvironment,
  StripePriceMap,
  StripePriceName,
  StripePricesFile,
} from "./stripe-prices.ts";

/** Set of all GROWTH_SEAT price IDs resolved from the Stripe catalog. */
const priceIds = (prices: StripePriceMap, names: readonly StripePriceName[]) =>
  new Set(names.map((name) => prices[name]));

/** Set of all GROWTH_EVENTS price IDs resolved from the Stripe catalog. */
const GROWTH_EVENTS_PRICE_NAMES = [
  "GROWTH_EVENTS_EUR_MONTHLY",
  "GROWTH_EVENTS_EUR_ANNUAL",
  "GROWTH_EVENTS_USD_MONTHLY",
  "GROWTH_EVENTS_USD_ANNUAL",
  // Pre-March 2026 prices (grandfathered customers on old €1/$1 per 100K rate)
  "GROWTH_EVENTS_EUR_MONTHLY_UNTIL_MAR_2026",
  "GROWTH_EVENTS_EUR_ANNUAL_UNTIL_MAR_2026",
  "GROWTH_EVENTS_USD_MONTHLY_UNTIL_MAR_2026",
  "GROWTH_EVENTS_USD_ANNUAL_UNTIL_MAR_2026",
] as const satisfies readonly StripePriceName[];

/** Checks whether a given price ID corresponds to a Growth seat price. */
export const isGrowthSeatPrice = (priceId: string, prices: StripePriceMap): boolean =>
  priceIds(prices, [
    "GROWTH_SEAT_EUR_MONTHLY",
    "GROWTH_SEAT_EUR_ANNUAL",
    "GROWTH_SEAT_USD_MONTHLY",
    "GROWTH_SEAT_USD_ANNUAL",
  ]).has(priceId);

/** Checks whether a given price ID corresponds to a Growth events price. */
export const isGrowthEventsPrice = (priceId: string, prices: StripePriceMap): boolean =>
  priceIds(prices, GROWTH_EVENTS_PRICE_NAMES).has(priceId);

/** Growth events prices with an annual interval — the ones whose accrued
 * usage would otherwise only be collected at renewal. */
const ANNUAL_GROWTH_EVENTS_PRICE_NAMES = [
  "GROWTH_EVENTS_EUR_ANNUAL",
  "GROWTH_EVENTS_USD_ANNUAL",
  "GROWTH_EVENTS_EUR_ANNUAL_UNTIL_MAR_2026",
  "GROWTH_EVENTS_USD_ANNUAL_UNTIL_MAR_2026",
] as const satisfies readonly StripePriceName[];

/** Checks whether a given price ID is an annually-billed Growth events price. */
export const isAnnualGrowthEventsPrice = (priceId: string, prices: StripePriceMap): boolean =>
  priceIds(prices, ANNUAL_GROWTH_EVENTS_PRICE_NAMES).has(priceId);

export type BillingInterval = "monthly" | "annual";

export type GrowthSeatPlanType = (typeof GROWTH_SEAT_PLAN_TYPES)[number];

/** Type guard: returns true for any of the four GROWTH_SEAT_* plan types. */
export const isGrowthSeatEventPlan = (planType: string): planType is GrowthSeatPlanType =>
  (GROWTH_SEAT_PLAN_TYPES as readonly string[]).includes(planType);

/** Builds the plan type string from currency + billing interval. */
export const resolveGrowthSeatPlanType = ({
  currency,
  interval,
}: {
  currency: Currency;
  interval: BillingInterval;
}): GrowthSeatPlanType => `GROWTH_SEAT_${currency}_${interval.toUpperCase()}` as GrowthSeatPlanType;

/** Extracts currency and billing interval from a GROWTH_SEAT plan type. */
export const parseGrowthSeatPlanType = (
  plan: string,
): { currency: Currency; billingInterval: BillingInterval } | null => {
  const match = plan.match(/^GROWTH_SEAT_(EUR|USD)_(MONTHLY|ANNUAL)$/);
  if (!match) return null;
  return {
    currency: match[1] as Currency,
    billingInterval: match[2]!.toLowerCase() as BillingInterval,
  };
};

/** Resolves the Stripe price ID for a Growth seat given currency and interval. */
export const resolveGrowthSeatPriceId = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): string => {
  const key = `GROWTH_SEAT_${currency}_${interval.toUpperCase()}` as StripePriceName;
  const priceId = prices[key];
  if (!priceId) {
    throw new Error(`Unsupported Growth seat price: ${currency}/${interval}`);
  }
  return priceId;
};

/** Resolves the Stripe price ID for Growth events given currency and interval. */
export const resolveGrowthEventsPriceId = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): string => {
  const key = `GROWTH_EVENTS_${currency}_${interval.toUpperCase()}` as StripePriceName;
  const priceId = prices[key];
  if (!priceId) {
    throw new Error(`Unsupported Growth events price: ${currency}/${interval}`);
  }
  return priceId;
};

/** Euros per dollar of usage on the dollar meters: the seat ratio, EUR 29 / USD 34 (ADR-201). */
export const GROWTH_USAGE_EUR_PER_USD = 0.85;

type UsagePriceNames = Record<BillingInterval, Record<Currency, StripePriceName>>;

/** The Instant Evals price for each interval and currency; all price the one dollar meter. */
export const GROWTH_INSTANT_EVAL_PRICE_NAMES = {
  monthly: { USD: "GROWTH_INSTANT_EVAL_USD", EUR: "GROWTH_INSTANT_EVAL_EUR" },
  annual: { USD: "GROWTH_INSTANT_EVAL_USD_ANNUAL", EUR: "GROWTH_INSTANT_EVAL_EUR_ANNUAL" },
} as const satisfies UsagePriceNames;

/** The PII redaction price for each interval and currency; all price the one dollar meter. */
export const GROWTH_PII_REDACTION_PRICE_NAMES = {
  monthly: { USD: "GROWTH_PII_REDACTION_USD", EUR: "GROWTH_PII_REDACTION_EUR" },
  annual: { USD: "GROWTH_PII_REDACTION_USD_ANNUAL", EUR: "GROWTH_PII_REDACTION_EUR_ANNUAL" },
} as const satisfies UsagePriceNames;

/** Every price name of a usage meter, whatever the interval or currency. */
export const usagePriceNames = (names: UsagePriceNames): StripePriceName[] =>
  Object.values(names).flatMap((byCurrency) => Object.values(byCurrency));

/**
 * The Instant Evals price on a Growth subscription in its interval and currency, when the mode
 * has one. Absent until provisioned: failing a checkout over another feature's meter would block
 * every Growth signup. The currency is the Stripe customer's, never the organization's own field.
 */
export const pickGrowthInstantEvalPriceId = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): string | undefined => prices[GROWTH_INSTANT_EVAL_PRICE_NAMES[interval][currency]];

/** Whether this deployment's Stripe mode has the Instant Evals price. */
export const isGrowthInstantEvalPriceProvisioned = ({
  prices,
}: {
  prices: StripePriceMap;
}): boolean => Boolean(prices.GROWTH_INSTANT_EVAL_USD);

const RETENTION_STORAGE_PRICE_NAMES = [
  "RETENTION_STORAGE_EUR_MONTHLY",
  "RETENTION_STORAGE_EUR_ANNUAL",
  "RETENTION_STORAGE_USD_MONTHLY",
  "RETENTION_STORAGE_USD_ANNUAL",
] as const satisfies readonly StripePriceName[];

/** The metered price for storage above 90 days in this currency and interval, when provisioned. */
export const pickRetentionStoragePriceId = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): string | undefined =>
  prices[`RETENTION_STORAGE_${currency}_${interval.toUpperCase()}` as StripePriceName];

/** Whether a subscription line bills storage above the included retention. */
export const isRetentionStoragePrice = (priceId: string, prices: StripePriceMap): boolean =>
  RETENTION_STORAGE_PRICE_NAMES.some((name) => prices[name] === priceId);

/** A retention above what Growth includes bills the storage it keeps beyond 90 days. */
export const retentionBillsStorage = (retentionDays: number | undefined): boolean =>
  retentionDays !== undefined && retentionDays > GROWTH_INCLUDED_RETENTION_DAYS;

/**
 * The PII redaction price on a Growth subscription in its interval and currency, when the mode
 * has one, and absent until provisioned, so a checkout never fails over it (ADR-201 decision 11).
 */
export const pickGrowthPiiRedactionPriceId = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): string | undefined => prices[GROWTH_PII_REDACTION_PRICE_NAMES[interval][currency]];

const STRIPE_INTERVAL = { monthly: "month", annual: "year" } as const satisfies Record<
  BillingInterval,
  string
>;

/** Each usage price in euros beside the dollar price it follows at the fixed ratio. */
const EURO_USAGE_PRICE_PAIRS = [
  GROWTH_INSTANT_EVAL_PRICE_NAMES,
  GROWTH_PII_REDACTION_PRICE_NAMES,
].flatMap((names: UsagePriceNames) =>
  (Object.keys(STRIPE_INTERVAL) as BillingInterval[]).map((interval) => names[interval]),
);

/**
 * Why the catalogue's mapped euro usage prices are wrong in this mode, or nothing: each must be a
 * euro price at the ratio times its dollar price, so an invoice never drifts from it.
 */
export const euroUsagePriceErrors = ({
  file,
  environment,
}: {
  file: StripePricesFile;
  environment: StripeEnvironment;
}): string[] =>
  EURO_USAGE_PRICE_PAIRS.flatMap(({ USD, EUR }) => {
    const euro = file.prices[file.mapping[EUR]?.[environment] ?? ""];
    if (!euro) return [];
    const dollar = file.prices[file.mapping[USD]?.[environment] ?? ""];
    if (dollar?.unitAmount == null) return [`${EUR} has no dollar price ${USD} to follow`];
    const expected = Math.round(dollar.unitAmount * GROWTH_USAGE_EUR_PER_USD);
    if (euro.currency === "eur" && euro.unitAmount === expected) return [];
    return [
      `${EUR} must be a eur price of ${expected} cents (${GROWTH_USAGE_EUR_PER_USD} of ${USD}), found ${euro.currency} ${euro.unitAmount}`,
    ];
  });

/**
 * Why the catalogue's mapped usage prices bill the wrong interval in this mode, or nothing: an
 * annual name on a monthly price would bring back Checkout's mixed-interval refusal.
 */
export const usagePriceIntervalErrors = ({
  file,
  environment,
}: {
  file: StripePricesFile;
  environment: StripeEnvironment;
}): string[] =>
  [GROWTH_INSTANT_EVAL_PRICE_NAMES, GROWTH_PII_REDACTION_PRICE_NAMES].flatMap(
    (names: UsagePriceNames) =>
      (Object.keys(STRIPE_INTERVAL) as BillingInterval[]).flatMap((interval) =>
        Object.values(names[interval]).flatMap((name) => {
          const price = file.prices[file.mapping[name]?.[environment] ?? ""];
          if (!price) return [];
          const billsInterval =
            price.recurring?.interval === STRIPE_INTERVAL[interval] &&
            price.recurring.intervalCount === 1;
          return billsInterval
            ? []
            : [
                `${name} must bill every ${STRIPE_INTERVAL[interval]}, found every ${price.recurring?.interval}`,
              ];
        }),
      ),
  );

/**
 * Stripe checkout line items for Growth: a seat item (quantity = coreMembers), metered events,
 * metered Instant Evals and PII redaction where provisioned, and metered storage above 90 days
 * of retention. No metered item carries a quantity.
 */
export const createCheckoutLineItems = ({
  coreMembers,
  currency,
  interval,
  prices,
  retentionDays,
}: {
  coreMembers: number;
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
  retentionDays?: number;
}): { price: string; quantity?: number }[] => {
  if (coreMembers < 1) {
    throw new InvalidSeatCountError(coreMembers);
  }
  const instantEvalPriceId = pickGrowthInstantEvalPriceId({ currency, interval, prices });
  const storagePriceId = retentionBillsStorage(retentionDays)
    ? pickRetentionStoragePriceId({ currency, interval, prices })
    : undefined;
  const piiRedactionPriceId = pickGrowthPiiRedactionPriceId({ currency, interval, prices });

  return [
    {
      price: resolveGrowthSeatPriceId({ currency, interval, prices }),
      quantity: coreMembers,
    },
    {
      price: resolveGrowthEventsPriceId({ currency, interval, prices }),
    },
    ...(instantEvalPriceId ? [{ price: instantEvalPriceId }] : []),
    ...(piiRedactionPriceId ? [{ price: piiRedactionPriceId }] : []),
    ...(storagePriceId ? [{ price: storagePriceId }] : []),
  ];
};

/** Developer seats: sold only where an operator configured their optional catalogue price. */
const DEVELOPER_SEAT_PRICE_NAMES = [
  "DEVELOPER_SEAT_EUR_MONTHLY",
  "DEVELOPER_SEAT_EUR_ANNUAL",
  "DEVELOPER_SEAT_USD_MONTHLY",
  "DEVELOPER_SEAT_USD_ANNUAL",
] as const satisfies readonly StripePriceName[];

/** Whether Developer seats are sold in this currency and interval, and at which price. */
export type DeveloperSeatOffer = { sold: true; priceId: string } | { sold: false };

/** The configured Developer seat price for this currency and interval, if one is configured. */
export const developerSeatOfferFor = ({
  currency,
  interval,
  prices,
}: {
  currency: Currency;
  interval: BillingInterval;
  prices: StripePriceMap;
}): DeveloperSeatOffer => {
  const key = `DEVELOPER_SEAT_${currency}_${interval.toUpperCase()}` as StripePriceName;
  const priceId = prices[key];
  return priceId ? { sold: true, priceId } : { sold: false };
};

/** Whether a subscription line bills Developer seats. */
export const isDeveloperSeatPrice = (priceId: string, prices: StripePriceMap): boolean =>
  DEVELOPER_SEAT_PRICE_NAMES.some((name) => prices[name] === priceId);

/** What data retention tells billing about storage past the included retention. */
const retentionStorageReportSchemaDefinition = z
  .object({
    organizationId: z.string().min(1),
    /** The longest retention any of the organization's rules keeps; 0 keeps forever. */
    longestRetentionDays: z.number().int().nonnegative(),
    /**
     * The bytes stored in rows older than the included 90 days, measured now. Absent when the
     * retention changed and only the subscription line has to follow it.
     */
    bytesAboveIncluded: z.number().finite().nonnegative().optional(),
    /** When the bytes were measured, in epoch milliseconds; it names the day the share covers. */
    measuredAt: z.number().int().nonnegative().optional(),
    /**
     * Set only when someone who manages the subscription chose a billed retention: the one way
     * the storage line is added outside checkout. Without it a missing line stays missing.
     */
    addLine: z.literal(true).optional(),
  })
  .strict();
export interface RetentionStorageReportSchema extends Named<
  typeof retentionStorageReportSchemaDefinition
> {}
export const retentionStorageReportSchema: RetentionStorageReportSchema =
  retentionStorageReportSchemaDefinition;
export type RetentionStorageReport = z.infer<typeof retentionStorageReportSchema>;

/** What recording one organization's storage did. */
export type RetentionStorageOutcome = Readonly<{
  /** `skipped`: no Growth seat subscription, or the storage price is not provisioned here. */
  line: "added" | "kept" | "removed" | "absent" | "skipped";
  /** The GB-month share sent to the meter, when a measurement was sent. */
  reportedGbMonths: number | null;
}>;

/** The storage meter's identifier: one per organization and UTC day, so a day bills once. */
export function retentionStorageMeterIdentifier({
  organizationId,
  day,
}: {
  organizationId: string;
  day: string;
}): string {
  return `retention-storage:${organizationId}:${day}`;
}

/** Bytes in one GB, as storage is priced. */
export const BYTES_PER_GB = 1_000_000_000;

/**
 * One day's share of a GB-month: the GB stored that day over the days in its month. The meter
 * sums the daily shares, so a month reported every day bills the month's average GB.
 */
export function dailyGbMonthShare({
  bytes,
  daysInMonth,
}: {
  bytes: number;
  daysInMonth: number;
}): number {
  return bytes / BYTES_PER_GB / daysInMonth;
}

/** The UTC calendar day a storage measurement was taken on, and how many days its month has. */
export function retentionStorageDayOf(atMs: number): { day: string; daysInMonth: number } {
  const date = Temporal.Instant.fromEpochMilliseconds(atMs).toZonedDateTimeISO("UTC").toPlainDate();
  return { day: date.toString(), daysInMonth: date.daysInMonth };
}

/**
 * The currency a usage price is quoted in, for display only: the charge follows the Stripe
 * subscription (ADR-201 decision 11). "loading" while the first read is in flight, "unknown" once
 * it failed with no answer. Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */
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
