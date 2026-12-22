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

type FinancedUse = "traces" | "evaluations" | "gateway";

/**
 * What each use does from the cap to the end of the month: the only place that decides it.
 * `rule_based` is Presidio, counted as financing_capped; `model` stays on it at no price. A caller
 * that does not handle a use's new answer stops compiling.
 */
const PAST_THE_CAP = {
  traces: "rule_based",
  evaluations: "model",
  gateway: "model",
} as const satisfies Readonly<Record<FinancedUse, "rule_based" | "model">>;

/** Where a use goes while LangWatch pays or stopped at the cap; `not_financed` is priced. */
export function financedRouteOf<Use extends FinancedUse>({
  state,
  use,
}: {
  state: FinancingState;
  use: Use;
}): "model" | "not_financed" | (typeof PAST_THE_CAP)[Use] {
  if (state === "financed") return "model";
  return state === "capped" ? PAST_THE_CAP[use] : "not_financed";
}

/** One organization's model use on one UTC day, every use summed. */
export type PiiModelDay = Readonly<{
  /** The day's start, epoch ms. */
  day: number;
  /** Characters the model was sent and answered, priced or not. */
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
