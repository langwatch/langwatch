/**
 * Strict PII LangWatch Cloud pays for: its monthly cap, and what the settings page asks an admin
 * with. And what PII checks (evaluators, guardrails, /v1/pii) cost, and their monthly maximum.
 * Specs: modules/data-privacy/specs/{pii-model-financing,pii-checks-monthly-maximum}.feature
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

/** Whether a rule hides names or places, which needs a price (pii-names-need-price.feature). */
export function hidesNames(
  pii: Pick<NonNullable<PiiSettings>, "level" | "entities"> | undefined,
): boolean {
  if (pii?.level === "strict") return true;
  const entities = pii?.level === "custom" ? (pii.entities ?? []) : [];
  return entities.some((entity) => entity === "PERSON" || entity === "LOCATION");
}

/** The maximum of an organization staff set none for: its checks in a UTC month, at list price. */
export const PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD = 100_000_000_000;

/** The share of the maximum at which admins and operators hear early. */
export const PII_CHECKS_WARNING_SHARE = 0.8;

/**
 * `charged` once the price is accepted: `by` names the first acceptance, an admin's for checks or
 * for the whole organization, or `staff` when LangWatch set the charge for checks without one.
 * `kept_free` by staff up to the maximum. `licensed`: self-hosted.
 */
export type PiiCheckTerms = Readonly<{
  terms:
    | Readonly<{ kind: "not_accepted" }>
    | Readonly<{
        kind: "charged";
        by: "checks_price" | "organization_price" | "staff";
        since: number;
      }>
    | Readonly<{ kind: "kept_free" }>
    | Readonly<{ kind: "licensed" }>;
  /** The most its checks may use in a UTC month at list price; null when licensed. */
  monthlyMaximumNanoUsd: number | null;
  /** This UTC month's use at list price; null when licensed or unreadable. */
  usedNanoUsd: number | null;
  /** When paused checks run again, epoch ms; null while they run. */
  pausedUntil: number | null;
}>;

/**
 * What staff set, in place of what they set before; `none` takes it away. `charged` without an
 * amount has the default maximum. `maximum` changes the amount alone and leaves a charge in place.
 */
export type PiiCheckTermsWrite = Readonly<{ organizationId: string }> &
  (
    | Readonly<{ kind: "kept_free"; monthlyMaximumUsd: number }>
    | Readonly<{ kind: "charged"; monthlyMaximumUsd?: number }>
    | Readonly<{ kind: "maximum"; monthlyMaximumUsd: number }>
    | Readonly<{ kind: "none" }>
  );
