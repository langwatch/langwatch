/**
 * Strict PII LangWatch Cloud pays for on an organization's behalf: its monthly cap, and what the
 * settings page asks an admin with. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { DataPrivacyConfig } from "./data-privacy.ts";

/** Our cost of one financed organization's model use in a UTC month before its check stops. */
export const PII_FINANCING_MONTHLY_CAP_NANO_USD = 30_000_000_000;

/** The month's cost at which operators hear early, while the check still runs. */
export const PII_FINANCING_WARNING_NANO_USD = 20_000_000_000;

/** The days a monthly estimate covers, and the most it is read from. */
export const PII_FINANCING_ESTIMATE_DAYS = 30;

/** When the Strict check stopped at the monthly cap runs again, epoch ms; null while it runs. */
const stoppedUntil = z.number().int().nullable();

/**
 * Whether a PII change asks an admin to pay: `financed` until one accepts, `ended` after that,
 * `kept_free` when staff keep its traces free, `none` when LangWatch never paid.
 */
const piiModelFinancingSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("ended") }).strict(),
  z.object({ kind: z.literal("kept_free"), checksNeedPayer: z.boolean(), stoppedUntil }).strict(),
  z
    .object({
      kind: z.literal("financed"),
      /** 30 days of its recent use at the published price; null while no use is recorded. */
      estimatedMonthlyNanoUsd: z.number().int().nonnegative().nullable(),
      /** Only an organization admin may accept paying for the whole organization. */
      canAccept: z.boolean(),
      /** Whether PII evaluators, guardrails and /v1/pii wait for the acceptance; else they run. */
      checksNeedPayer: z.boolean(),
      /** On the free plan: accepting starts /v1/pii only, evaluators and guardrails need a plan. */
      checksNeedPlan: z.boolean(),
      stoppedUntil,
    })
    .strict(),
]);
export interface PiiModelFinancingSchema extends Named<typeof piiModelFinancingSchemaDefinition> {}
export const piiModelFinancingSchema: PiiModelFinancingSchema = piiModelFinancingSchemaDefinition;
export type PiiModelFinancing = z.infer<typeof piiModelFinancingSchema>;

/**
 * Why a PII evaluator, guardrail or /v1/pii call does not run: no accepted price, no bill, the
 * month's maximum, or, for an evaluator or guardrail of an organization whose traces LangWatch
 * paid for, no paid plan.
 */
export const PII_CHECK_REFUSALS = [
  "price_not_accepted",
  "not_chargeable",
  "plan_required",
  "monthly_maximum_reached",
] as const;
export type PiiCheckRefusal = (typeof PII_CHECK_REFUSALS)[number];

/** Where an organization admin accepts the price. */
export const PII_PRICE_SETTINGS_PATH = "/settings/data-privacy";

/** What a check with no payer says, in an evaluation's result and in the /v1/pii error. */
export const PII_CHECK_REFUSAL_TEXTS: Readonly<Record<PiiCheckRefusal, string>> = {
  price_not_accepted: `PII checks are a paid feature on this plan. An organization admin can accept the price in Settings, Data privacy (${PII_PRICE_SETTINGS_PATH}).`,
  not_chargeable:
    "PII checks are a paid feature, and we cannot charge for them on this plan yet. Contact support@langwatch.ai to turn them on.",
  plan_required:
    "PII evaluators and guardrails need a paid plan. Upgrade the plan and accept the price of the PII model to turn them on.",
  monthly_maximum_reached:
    "Not checked for PII: this month's maximum for PII checks is reached. Checks run again next month (UTC). Contact support@langwatch.ai to raise the maximum.",
};

export type PiiModelKeptFreeWrite = Readonly<{ organizationId: string; keptFree: boolean }>;
/** `onFreeList`: the organization has the free flag too, without which the mark changes nothing. */
export type PiiModelKeptFree = Readonly<{ keptFree: boolean; onFreeList: boolean }>;

type PiiSettings = DataPrivacyConfig["pii"];

/** Postgres gives a stored object its keys in an order of its own. */
function withSortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withSortedKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([name, inner]) => [name, withSortedKeys(inner)]),
  );
}

function piiSettingsKey(pii: PiiSettings): string {
  if (!pii) return "inherited";
  const settings = Object.entries(pii)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .map(([name, value]) => [
      name,
      Array.isArray(value) ? [...new Set(value)].toSorted() : withSortedKeys(value),
    ])
    .toSorted(([a], [b]) => String(a).localeCompare(String(b)));
  return JSON.stringify(settings);
}

/** Whether a write changes a rule's PII settings; an absent list is the same as an empty one. */
export function changesPiiSettings({
  before,
  after,
}: {
  before: PiiSettings;
  after: PiiSettings;
}): boolean {
  return piiSettingsKey(before) !== piiSettingsKey(after);
}
