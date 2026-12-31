/** The price of PII detection, as the page says it before switching it on. */
import { PII_REDACTION_USD_PER_MILLION_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type Currency,
  GROWTH_USAGE_EUR_PER_USD,
  usagePriceIn,
  type UsageCurrencyReading,
} from "@langwatch/enterprise-billing-contract";
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";

import { engineBadgeOf, type PiiStatus } from "./online-evaluation-results-words.ts";
import { isOlderThanPiiPrice, type PiiCheckAge, runsOlderPiiChecks } from "./pii-older-checks.ts";

/** What a PII guardrail that is off does, wherever the page shows one. */
export const PII_GUARDRAIL_OFF = "Off. This guardrail checks nothing and lets everything through.";

const CHECKS_NOTHING = {
  traces: "Until then, traces aren't checked.",
  guardrail: "Until then, this guardrail checks nothing and lets everything through.",
  guardrails:
    "Until then, guardrails that detect PII check nothing and let everything through, also those that fail closed.",
};

/** What the PII model adds to the simple check, which finds some names and places itself. */
export const PII_MODEL_FINDS_MORE = "Our PII model also finds names and places it misses.";

const RUNS_SIMPLE_CHECK = `This runs the free simple check. ${PII_MODEL_FINDS_MORE}`;

/** What PII detection older than its price runs without a payer. */
export const PII_RUNS_SIMPLE_CHECK = {
  traces: RUNS_SIMPLE_CHECK,
  guardrail: RUNS_SIMPLE_CHECK,
  guardrails: `Older guardrails run the free simple check. ${PII_MODEL_FINDS_MORE} Newer ones check nothing and let everything through, also those that fail closed.`,
};

/** What newer PII detection does until an admin accepts the price of the PII model. */
export const PII_NEEDS_MODEL = {
  traces: "Traces are not checked until our PII model is switched on.",
  guardrail:
    "This guardrail checks nothing and lets everything through until our PII model is switched on.",
};

/** The simple check, offered where an older one is switched on. */
export const PII_SIMPLE_CHECK_OFFER = `This one can run the free simple check. ${PII_MODEL_FINDS_MORE}`;

/** Where it could not be read whether the simple check is offered. */
export const PII_SIMPLE_CHECK_UNREAD =
  "We couldn't check whether this one can run the free simple check instead.";

/** The simple check, offered below the price of the PII model. */
export const PII_SIMPLE_CHECK_INSTEAD =
  "Or keep the free simple check, without the names and places only the model finds.";

/** An amount counted in dollars, in the currency its price is quoted in. */
function amountOf({ nanoUsd, currency }: { nanoUsd: number; currency: Currency }): string {
  const rate = currency === "EUR" ? GROWTH_USAGE_EUR_PER_USD : 1;
  const cents = Math.round((nanoUsd / 10_000_000) * rate);
  const fractionDigits = cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(cents / 100);
}

function maximumReachedTextOf({
  monthlyMaximumNanoUsd: maximum,
  usedNanoUsd: used,
  currency,
}: Pick<MonitorPiiCheckTerms, "monthlyMaximumNanoUsd" | "usedNanoUsd"> & {
  currency: UsageCurrencyReading;
}): string {
  const isCurrencyRead = currency !== "loading" && currency !== "unknown";
  if (maximum === null || used === null || !isCurrencyRead) {
    return "Your organization reached its monthly maximum for PII checks.";
  }
  const amounts = {
    used: amountOf({ nanoUsd: used, currency }),
    maximum: amountOf({ nanoUsd: maximum, currency }),
  };
  return `Your organization used ${amounts.used} of its ${amounts.maximum} monthly maximum for PII checks.`;
}

/** Why PII checks stopped for the month and when they start again; no currency, no amounts. */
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

/** What PII detection that is on runs without the PII model, or why it checks nothing. */
export function piiCannotRunTextOf({
  unavailable: { reason, howToEnable, upgrade },
  checks,
  runsSimpleCheck,
}: {
  unavailable: EvaluatorUnavailability;
  checks: keyof typeof CHECKS_NOTHING;
  /** Whether the ones older than the price go on with the simple check. */
  runsSimpleCheck: boolean;
}): string {
  if (runsSimpleCheck) return PII_RUNS_SIMPLE_CHECK[checks];
  // Where an upgrade fixes it, the button beside the text says how.
  const why = upgrade ? reason : `${reason} ${howToEnable}`;
  return `${why} ${CHECKS_NOTHING[checks]}`;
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

/**
 * Whether PII detection that is on checks nothing: it is past the monthly maximum, or without a
 * payer and not older than its price. False until both reads told.
 */
export function piiChecksNothing({
  monitor,
  terms,
  access,
}: {
  monitor: Omit<Parameters<typeof piiStatusOf>[0], "terms"> & PiiCheckAge;
  terms: MonitorPiiCheckTerms | undefined;
  /** What the evaluator list says of the PII model; undefined until read. */
  access: Readonly<{ unavailable: unknown; needsPayer: boolean }> | undefined;
}): boolean {
  if (!monitor.enabled || engineBadgeOf(monitor)?.kind !== "pii" || !terms) return false;
  // Also where no price is accepted, which its status names first.
  if (terms.pausedUntil !== null) return true;
  if (!access || !(access.unavailable || access.needsPayer)) return false;
  return !(runsOlderPiiChecks(terms) && isOlderThanPiiPrice(monitor));
}

/** The word and colour of an evaluation's status; the switch beside it stays as it is. */
export function monitorStatusOf({
  enabled,
  checksNothing = false,
}: {
  enabled: boolean;
  checksNothing?: boolean | undefined;
}): Readonly<{ label: string; palette: "gray" | "green" | "orange" }> {
  if (!enabled) return { label: "Paused", palette: "gray" };
  if (checksNothing) return { label: "Not checking", palette: "orange" };
  return { label: "Active", palette: "green" };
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
  currency,
}: Pick<MonitorPiiCheckTerms, "monthlyMaximumNanoUsd"> & { currency: Currency }): string {
  const pause =
    maximum === null
      ? ""
      : ` Checks pause for the month at about ${amountOf({ nanoUsd: maximum, currency })}.`;
  return `From now on your organization pays for its PII checks: online evaluations, gateway guardrails and API calls.${pause}`;
}

/** The price in the reader's currency; only the euro price leaves VAT out. */
export function piiDetectionPriceOf(currency: Currency): string {
  const price = usagePriceIn({ usd: PII_REDACTION_USD_PER_MILLION_CHARACTERS, currency });
  const vat = currency === "EUR" ? ", excl. VAT" : "";
  return `PII detection costs ${price} per 1M characters it reads${vat}.`;
}
