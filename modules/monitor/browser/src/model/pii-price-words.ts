/** The price of PII detection, as the page says it before switching it on. */
import { PII_REDACTION_USD_PER_MILLION_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { type Currency, usagePriceIn } from "@langwatch/enterprise-billing-contract";
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";

import { engineBadgeOf, type PiiStatus } from "./online-evaluation-results-words.ts";

/** What a PII guardrail that is off does, wherever the page shows one. */
export const PII_GUARDRAIL_OFF = "Off. This guardrail checks nothing and lets everything through.";

const CHECKS_NOTHING = {
  traces: "Traces until then are not checked.",
  guardrail: "Until then this guardrail checks nothing and lets everything through.",
  guardrails:
    "Until then guardrails that detect PII check nothing and let everything through, also those that fail closed.",
};

/** The maximum is set and counted in dollars, whatever currency the organization pays in. */
function dollarsOf(nanoUsd: number): string {
  const cents = Math.round(nanoUsd / 10_000_000);
  const fractionDigits = cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(cents / 100);
}

function maximumReachedTextOf({
  monthlyMaximumNanoUsd: maximum,
  usedNanoUsd: used,
}: Pick<MonitorPiiCheckTerms, "monthlyMaximumNanoUsd" | "usedNanoUsd">): string {
  if (maximum === null || used === null) {
    return "Your organization reached its monthly maximum for PII checks.";
  }
  return `Your organization used ${dollarsOf(used)} of its ${dollarsOf(maximum)} monthly maximum for PII checks.`;
}

/** Why PII checks stopped for the month, and when they start again. */
export function piiPausedTextOf({
  pausedUntil,
  timeZone,
  checks,
  ...use
}: Parameters<typeof maximumReachedTextOf>[0] & {
  /** Epoch milliseconds. */
  pausedUntil: number;
  timeZone: string;
  checks: keyof typeof CHECKS_NOTHING;
}): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long" });
  const reached = maximumReachedTextOf(use);
  return `${reached} They start again on ${day.format(pausedUntil)}. ${CHECKS_NOTHING[checks]}`;
}

/** Why PII detection that is on cannot run here, and what happens to the text until it can. */
export function piiCannotRunTextOf({
  unavailable: { reason, howToEnable },
  checks,
}: {
  unavailable: EvaluatorUnavailability;
  checks: keyof typeof CHECKS_NOTHING;
}): string {
  return `${reason} ${howToEnable} ${CHECKS_NOTHING[checks]}`;
}

/** A guardrail that is off, or PII detection that is on and that its price or maximum stops. */
export function piiStatusOf({
  enabled,
  executionMode,
  terms,
  ...engine
}: Parameters<typeof engineBadgeOf>[0] & {
  enabled: boolean;
  executionMode: string;
  /** Undefined until read, when nothing is said of the price or the maximum. */
  terms: MonitorPiiCheckTerms | undefined;
}): PiiStatus {
  if (engineBadgeOf(engine)?.kind !== "pii") return null;
  if (!enabled) return executionMode === "AS_GUARDRAIL" ? "off_guardrail" : null;
  if (terms?.kind === "not_accepted") return "price_unconfirmed";
  return terms && terms.pausedUntil !== null ? "maximum_reached" : null;
}

const HOUR_MS = 3_600_000;

/** When to read the terms again: at the end of a pause, by the hour as timers end within weeks. */
export function nextTermsReadMs({
  pausedUntil,
  now,
}: Pick<MonitorPiiCheckTerms, "pausedUntil"> & { now: number }): number | false {
  if (pausedUntil === null) return false;
  return Math.min(Math.max(pausedUntil - now, 0) + 1000, HOUR_MS);
}

/** Whether PII checks cost the organization something: not where staff or a licence cover them. */
export function piiChecksHavePrice({ kind }: Pick<MonitorPiiCheckTerms, "kind">): boolean {
  return kind === "not_accepted" || kind === "charged";
}

/** What an admin's yes to the price starts, for every PII check of the organization. */
export function piiYesTextOf({
  monthlyMaximumNanoUsd: maximum,
}: Pick<MonitorPiiCheckTerms, "monthlyMaximumNanoUsd">): string {
  const pause =
    maximum === null ? "" : ` Checks pause for the month at about ${dollarsOf(maximum)}.`;
  return `From now on your organization pays for its PII checks: online evaluations, gateway guardrails and API calls.${pause}`;
}

/** The price in the reader's currency; only the euro price leaves VAT out. */
export function piiDetectionPriceOf(currency: Currency): string {
  const price = usagePriceIn({ usd: PII_REDACTION_USD_PER_MILLION_CHARACTERS, currency });
  const vat = currency === "EUR" ? ", excl. VAT" : "";
  return `PII detection costs ${price} per 1M characters it reads${vat}.`;
}
