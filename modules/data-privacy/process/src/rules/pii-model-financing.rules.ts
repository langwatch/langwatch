/**
 * What an organization's days on the PII model come to: the month's cost LangWatch absorbed, and
 * the monthly price of its use. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import {
  PII_FINANCING_ESTIMATE_DAYS,
  PII_FINANCING_MONTHLY_CAP_NANO_USD,
  PII_FINANCING_WARNING_NANO_USD,
} from "@langwatch/data-privacy-contract";
import { Temporal } from "@langwatch/time";

import { piiRedactionPriceNanoUsd } from "./pii-redaction-spend.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `none`: never on the free list, or self-hosted. `financed`: LangWatch pays. `capped`: it stopped
 * paying, and the check, for this month. `ended`: an admin accepted paying, so it is priced.
 */
export type FinancingState = "none" | "financed" | "capped" | "ended";

type FinancedUse = "traces" | "traces_read_around" | "evaluations" | "gateway";
type FinancedRoute = "model" | "local_check" | "local_masks" | "payer_rule";

/**
 * What each use does while LangWatch pays and past its cap: the only place that decides it.
 * `local_check`: checked in-process, no model. `payer_rule`: free, or refused once
 * release_pii_checks_need_payer is on. `local_masks`: likely names masked in-process.
 */
const WHILE_LANGWATCH_PAYS = {
  financed: {
    traces: "model",
    traces_read_around: "model",
    evaluations: "payer_rule",
    gateway: "payer_rule",
  },
  capped: {
    traces: "local_check",
    traces_read_around: "local_masks",
    evaluations: "payer_rule",
    gateway: "payer_rule",
  },
} as const satisfies Readonly<
  Record<"financed" | "capped", Readonly<Record<FinancedUse, FinancedRoute>>>
>;

/** Where a use goes while LangWatch pays or stopped at the cap; `not_financed` is priced. */
export function financedRouteOf<Use extends FinancedUse>({
  state,
  use,
}: {
  state: FinancingState;
  use: Use;
}): (typeof WHILE_LANGWATCH_PAYS)["financed" | "capped"][Use] | "not_financed" {
  return state === "financed" || state === "capped"
    ? WHILE_LANGWATCH_PAYS[state][use]
    : "not_financed";
}

/** One organization's use of the model on one UTC day. */
export type PiiModelDay = Readonly<{
  /** The day's start, epoch ms. */
  day: number;
  /** Trace characters the model answered, priced or not, or the cap kept from it. */
  characters: number;
  /** The same of unpriced calls as they would be billed, texts held back included. */
  freeCharacters: number;
  /** What the unpriced calls cost LangWatch, whatever they were for, in nano-USD. */
  freeCostNanoUsd: number;
}>;

function utcClock(ms: number) {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO("UTC");
}

/** The first UTC day of the month `now` falls in, epoch ms. */
export function utcMonthStartOf(now: number): number {
  return utcClock(now).with({ day: 1 }).startOfDay().epochMilliseconds;
}

/** The first UTC day of the month after `now`, epoch ms: when a stopped check runs again. */
export function nextUtcMonthStartOf(now: number): number {
  return utcClock(utcMonthStartOf(now)).add({ months: 1 }).epochMilliseconds;
}

/** The month a start names, as `2026-12`. */
export function monthNameOf(monthStart: number): string {
  return utcClock(monthStart).toPlainDate().toPlainYearMonth().toString();
}

/** The alert a month's cost calls for. */
export function financingAlertOf(spentNanoUsd: number): "none" | "warning" | "cap" {
  if (spentNanoUsd > PII_FINANCING_MONTHLY_CAP_NANO_USD) return "cap";
  return spentNanoUsd >= PII_FINANCING_WARNING_NANO_USD ? "warning" : "none";
}

/** The day an alert is recorded under: the month's 1st for the early one, its 2nd for the cap. */
export function alertDayOf({
  monthStart,
  alert,
}: {
  monthStart: number;
  alert: "warning" | "cap";
}): number {
  return alert === "cap" ? monthStart + DAY_MS : monthStart;
}

/** A time to the minute, as `2026-12-25T16:30Z`. */
export function utcMinuteOf(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toString({ smallestUnit: "minute" });
}

export function absorbedCostNanoUsd(days: readonly PiiModelDay[]): number {
  return days.reduce((total, day) => total + day.freeCostNanoUsd, 0);
}

/**
 * The days' characters at the published price, over 30 days; zero when nothing was answered. A
 * shorter history is scaled up from its first day, counted as one whole day at least. A day
 * tallied before free characters were counted has only what was sent.
 */
export function estimatedMonthlyPriceNanoUsd({
  days,
  now,
}: {
  days: readonly PiiModelDay[];
  now: number;
}): number {
  const used = days.filter((day) => day.characters > 0 || day.freeCharacters > 0);
  if (used.length === 0) return 0;
  const characters = used.reduce(
    (total, day) => total + Math.max(day.characters, day.freeCharacters),
    0,
  );
  const covered = (now - Math.min(...used.map((day) => day.day))) / DAY_MS;
  const daysCovered = Math.min(Math.max(covered, 1), PII_FINANCING_ESTIMATE_DAYS);
  return piiRedactionPriceNanoUsd({
    characters: Math.round((characters * PII_FINANCING_ESTIMATE_DAYS) / daysCovered),
    free: false,
  });
}
