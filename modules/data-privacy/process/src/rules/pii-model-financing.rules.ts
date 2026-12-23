/**
 * What an organization's days on the PII model come to: the month's cost LangWatch absorbed, and
 * the monthly price of its use. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import { PII_FINANCING_ESTIMATE_DAYS } from "@langwatch/data-privacy-contract";
import { Temporal } from "@langwatch/time";

import { piiRedactionPriceNanoUsd } from "./pii-redaction-spend.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `none`: never on the free list, or self-hosted. `financed`: LangWatch pays. `capped`: it stopped
 * paying for this month. `ended`: an admin accepted paying, so the organization is priced.
 */
export type FinancingState = "none" | "financed" | "capped" | "ended";

type FinancedUse = "traces" | "traces_read_around" | "evaluations" | "gateway";
type FinancedRoute = "model" | "rule_based" | "local_masks" | "refused";

/**
 * What each use does while LangWatch pays and past its cap: the only place that decides it.
 * `rule_based` is Presidio, counted as financing_capped. `refused`: LangWatch pays for traces only.
 * `local_masks`: likely names masked without a model, for a project that reads around patterns; it
 * never goes to Presidio.
 */
const WHILE_LANGWATCH_PAYS = {
  financed: {
    traces: "model",
    traces_read_around: "model",
    evaluations: "refused",
    gateway: "refused",
  },
  capped: {
    traces: "rule_based",
    traces_read_around: "local_masks",
    evaluations: "refused",
    gateway: "refused",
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

/** One organization's use of the model for its traces on one UTC day. */
export type PiiModelDay = Readonly<{
  /** The day's start, epoch ms. */
  day: number;
  /** Trace characters the model was sent and answered, priced or not. */
  characters: number;
  /** Characters of unpriced calls as they would be billed, texts held back included. */
  freeCharacters: number;
  /** What the unpriced calls cost LangWatch, in nano-USD. */
  freeCostNanoUsd: number;
}>;

function utcClock(ms: number) {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO("UTC");
}

/** The first UTC day of the month `now` falls in, epoch ms. */
export function utcMonthStartOf(now: number): number {
  return utcClock(now).with({ day: 1 }).startOfDay().epochMilliseconds;
}

/** The month a start names, as `2026-12`. */
export function monthNameOf(monthStart: number): string {
  return utcClock(monthStart).toPlainDate().toPlainYearMonth().toString();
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
