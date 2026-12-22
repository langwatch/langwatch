/**
 * Strict PII LangWatch Cloud pays for on an organization's behalf: its monthly cap, and what the
 * settings page asks an admin with. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { DataPrivacyConfig } from "./data-privacy.ts";

/** Our cost of one financed organization's model use in a UTC month before Strict leaves it. */
export const PII_FINANCING_MONTHLY_CAP_NANO_USD = 30_000_000_000;

/** The days a monthly estimate covers, and the most it is read from. */
export const PII_FINANCING_ESTIMATE_DAYS = 30;

/**
 * Whether LangWatch pays for the organization's model: `financed` until an admin accepts paying,
 * `ended` after that, `none` when it never did.
 */
const piiModelFinancingSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("ended") }).strict(),
  z
    .object({
      kind: z.literal("financed"),
      /** 30 days of its recent use at the published price; null while no use is recorded. */
      estimatedMonthlyNanoUsd: z.number().int().nonnegative().nullable(),
      /** Only an organization admin may accept paying for the whole organization. */
      canAccept: z.boolean(),
    })
    .strict(),
]);
export interface PiiModelFinancingSchema extends Named<typeof piiModelFinancingSchemaDefinition> {}
export const piiModelFinancingSchema: PiiModelFinancingSchema = piiModelFinancingSchemaDefinition;
export type PiiModelFinancing = z.infer<typeof piiModelFinancingSchema>;

type PiiSettings = DataPrivacyConfig["pii"];

function piiSettingsKey(pii: PiiSettings): string {
  if (!pii) return "inherited";
  const settings = Object.entries(pii)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .map(([name, value]) => [name, Array.isArray(value) ? [...value].toSorted() : value])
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
