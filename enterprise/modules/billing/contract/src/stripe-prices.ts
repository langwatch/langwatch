import type { Named } from "@langwatch/module";
import { z } from "zod";

export const STRIPE_PRICE_NAMES = [
  "PRO",
  "GROWTH",
  "LAUNCH",
  "LAUNCH_ANNUAL",
  "ACCELERATE",
  "ACCELERATE_ANNUAL",
  "LAUNCH_USERS",
  "ACCELERATE_USERS",
  "LAUNCH_TRACES_10K",
  "ACCELERATE_TRACES_100K",
  "LAUNCH_ANNUAL_TRACES_10K",
  "ACCELERATE_ANNUAL_TRACES_100K",
  "LAUNCH_ANNUAL_USERS",
  "ACCELERATE_ANNUAL_USERS",
  "GROWTH_SEAT_EUR_MONTHLY",
  "GROWTH_SEAT_EUR_ANNUAL",
  "GROWTH_SEAT_USD_MONTHLY",
  "GROWTH_SEAT_USD_ANNUAL",
  "GROWTH_EVENTS_EUR_MONTHLY",
  "GROWTH_EVENTS_EUR_ANNUAL",
  "GROWTH_EVENTS_USD_MONTHLY",
  "GROWTH_EVENTS_USD_ANNUAL",
  "GROWTH_EVENTS_EUR_MONTHLY_UNTIL_MAR_2026",
  "GROWTH_EVENTS_EUR_ANNUAL_UNTIL_MAR_2026",
  "GROWTH_EVENTS_USD_MONTHLY_UNTIL_MAR_2026",
  "GROWTH_EVENTS_USD_ANNUAL_UNTIL_MAR_2026",
  "GROWTH_INSTANT_EVAL_USD",
  "GROWTH_INSTANT_EVAL_EUR",
  "GROWTH_PII_REDACTION_USD",
  "GROWTH_PII_REDACTION_EUR",
  "GROWTH_INSTANT_EVAL_USD_ANNUAL",
  "GROWTH_INSTANT_EVAL_EUR_ANNUAL",
  "GROWTH_PII_REDACTION_USD_ANNUAL",
  "GROWTH_PII_REDACTION_EUR_ANNUAL",
  "CONNECTED_HOSTED_USAGE_QUARTERLY",
  "DEVELOPER_SEAT_EUR_MONTHLY",
  "DEVELOPER_SEAT_EUR_ANNUAL",
  "DEVELOPER_SEAT_USD_MONTHLY",
  "DEVELOPER_SEAT_USD_ANNUAL",
  "RETENTION_STORAGE_EUR_MONTHLY",
  "RETENTION_STORAGE_EUR_ANNUAL",
  "RETENTION_STORAGE_USD_MONTHLY",
  "RETENTION_STORAGE_USD_ANNUAL",
] as const;

export type StripePriceName = (typeof STRIPE_PRICE_NAMES)[number];

/** The seat kinds a subscription bills as a line of their own; each has a floor. */
export const BILLED_SEAT_KINDS = ["full", "developer"] as const;
export type BilledSeatKind = (typeof BILLED_SEAT_KINDS)[number];

/**
 * Names that may be absent from the catalog in a given Stripe mode. They are
 * provisioned per mode by hand, so the feature stays off rather than the whole
 * deployment failing to boot; every other name is required.
 */
export const OPTIONAL_STRIPE_PRICE_NAMES: readonly StripePriceName[] = [
  "GROWTH_INSTANT_EVAL_USD",
  "GROWTH_INSTANT_EVAL_EUR",
  "GROWTH_PII_REDACTION_USD",
  "GROWTH_PII_REDACTION_EUR",
  "GROWTH_INSTANT_EVAL_USD_ANNUAL",
  "GROWTH_INSTANT_EVAL_EUR_ANNUAL",
  "GROWTH_PII_REDACTION_USD_ANNUAL",
  "GROWTH_PII_REDACTION_EUR_ANNUAL",
  "CONNECTED_HOSTED_USAGE_QUARTERLY",
  "DEVELOPER_SEAT_EUR_MONTHLY",
  "DEVELOPER_SEAT_EUR_ANNUAL",
  "DEVELOPER_SEAT_USD_MONTHLY",
  "DEVELOPER_SEAT_USD_ANNUAL",
  "RETENTION_STORAGE_EUR_MONTHLY",
  "RETENTION_STORAGE_EUR_ANNUAL",
  "RETENTION_STORAGE_USD_MONTHLY",
  "RETENTION_STORAGE_USD_ANNUAL",
];

/** Prices that are optional: absent until an operator provisions them in a mode. */
type OptionalStripePriceName =
  | "GROWTH_INSTANT_EVAL_USD"
  | "GROWTH_INSTANT_EVAL_EUR"
  | "GROWTH_PII_REDACTION_USD"
  | "GROWTH_PII_REDACTION_EUR"
  | "GROWTH_INSTANT_EVAL_USD_ANNUAL"
  | "GROWTH_INSTANT_EVAL_EUR_ANNUAL"
  | "GROWTH_PII_REDACTION_USD_ANNUAL"
  | "GROWTH_PII_REDACTION_EUR_ANNUAL"
  | "CONNECTED_HOSTED_USAGE_QUARTERLY"
  | "DEVELOPER_SEAT_EUR_MONTHLY"
  | "DEVELOPER_SEAT_EUR_ANNUAL"
  | "DEVELOPER_SEAT_USD_MONTHLY"
  | "DEVELOPER_SEAT_USD_ANNUAL"
  | "RETENTION_STORAGE_EUR_MONTHLY"
  | "RETENTION_STORAGE_EUR_ANNUAL"
  | "RETENTION_STORAGE_USD_MONTHLY"
  | "RETENTION_STORAGE_USD_ANNUAL";

export type StripeEnvironment = "test" | "live";

export type StripePriceMapping = Record<
  StripePriceName,
  Partial<Record<StripeEnvironment, string>> | undefined
>;

export const STRIPE_METER_NAMES = [
  "BILLABLE_EVENTS",
  "INSTANT_EVAL_USD",
  "RETENTION_STORAGE_GB",
  "PII_REDACTION_USD",
] as const;
export type StripeMeterName = (typeof STRIPE_METER_NAMES)[number];

/** Meters that may be absent from the catalog in a given Stripe mode. */
export const OPTIONAL_STRIPE_METER_NAMES: readonly StripeMeterName[] = [
  "INSTANT_EVAL_USD",
  "RETENTION_STORAGE_GB",
  "PII_REDACTION_USD",
];

/** An optional meter may be mapped in one mode and not the other. */
export type StripeMeterMapping = Record<
  StripeMeterName,
  Partial<Record<StripeEnvironment, string>> | undefined
>;
export type StripeMeterMap = Partial<Record<StripeMeterName, string>> &
  Record<
    Exclude<StripeMeterName, "INSTANT_EVAL_USD" | "PII_REDACTION_USD" | "RETENTION_STORAGE_GB">,
    string
  >;

export type StripePricesFile = {
  schemaVersion: number;
  updatedAt: string;
  mapping: StripePriceMapping;
  meters: StripeMeterMapping;
  prices: Record<string, StripePriceDetail>;
};

/** Resolved ids; an optional price is absent until its mode is provisioned. */
export type StripePriceMap = Partial<Record<StripePriceName, string>> &
  Record<Exclude<StripePriceName, OptionalStripePriceName>, string>;

const stripePriceRecurringSchemaDefinition = z.object({
  interval: z.enum(["day", "week", "month", "year"]),
  intervalCount: z.number(),
});
export interface StripePriceRecurringSchema extends Named<
  typeof stripePriceRecurringSchemaDefinition
> {}
export const stripePriceRecurringSchema: StripePriceRecurringSchema =
  stripePriceRecurringSchemaDefinition;

const stripePriceDetailSchemaDefinition = z.object({
  id: z.string(),
  active: z.boolean(),
  livemode: z.boolean(),
  product: z.string().nullable(),
  unitAmount: z.number().nullable(),
  currency: z.string(),
  type: z.enum(["one_time", "recurring"]),
  recurring: stripePriceRecurringSchema.nullable(),
  nickname: z.string().nullable(),
  lookupKey: z.string().nullable(),
  metadata: z.record(z.string(), z.string()),
});
export interface StripePriceDetailSchema extends Named<typeof stripePriceDetailSchemaDefinition> {}
export const stripePriceDetailSchema: StripePriceDetailSchema = stripePriceDetailSchemaDefinition;

export type StripePriceDetail = z.infer<typeof stripePriceDetailSchema>;

const stripeEnvironmentMappingSchema = z.object({
  test: z.string(),
  live: z.string(),
});

/** An optional name may be provisioned in one mode and not the other. */
const stripeOptionalEnvironmentMappingSchema = z.object({
  test: z.string().optional(),
  live: z.string().optional(),
});

const stripePriceMappingSchemaDefinition = z.object(
  Object.fromEntries(
    STRIPE_PRICE_NAMES.map((key) => [
      key,
      OPTIONAL_STRIPE_PRICE_NAMES.includes(key)
        ? stripeOptionalEnvironmentMappingSchema.optional()
        : stripeEnvironmentMappingSchema,
    ]),
  ) as Record<StripePriceName, typeof stripeEnvironmentMappingSchema>,
);
export interface StripePriceMappingSchema extends Named<
  typeof stripePriceMappingSchemaDefinition
> {}
export const stripePriceMappingSchema: StripePriceMappingSchema =
  stripePriceMappingSchemaDefinition;

const stripeMeterMappingSchemaDefinition = z.object(
  Object.fromEntries(
    STRIPE_METER_NAMES.map((key) => [
      key,
      OPTIONAL_STRIPE_METER_NAMES.includes(key)
        ? stripeOptionalEnvironmentMappingSchema.optional()
        : stripeEnvironmentMappingSchema,
    ]),
  ) as Record<StripeMeterName, typeof stripeEnvironmentMappingSchema>,
);
export interface StripeMeterMappingSchema extends Named<
  typeof stripeMeterMappingSchemaDefinition
> {}
export const stripeMeterMappingSchema: StripeMeterMappingSchema =
  stripeMeterMappingSchemaDefinition;

const stripePricesFileSchemaDefinition = z.object({
  schemaVersion: z.number(),
  updatedAt: z.string(),
  mapping: stripePriceMappingSchema,
  meters: stripeMeterMappingSchema,
  prices: z.record(z.string(), stripePriceDetailSchema),
});
export interface StripePricesFileSchema extends Named<typeof stripePricesFileSchemaDefinition> {}
export const stripePricesFileSchema: StripePricesFileSchema = stripePricesFileSchemaDefinition;
