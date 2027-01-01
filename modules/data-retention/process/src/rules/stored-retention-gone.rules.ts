/**
 * Which days of a project's data are gone although its setting still keeps them: the usage meter
 * counted events on the day, and the table holds no row of it. Pure.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import {
  INDEFINITE_RETENTION_DAYS,
  type StoredRetentionGone,
} from "@langwatch/data-retention-contract";
import type { UsageCategory } from "@langwatch/entitlement-contract";
import { Temporal } from "@langwatch/time";

import { dayNumberOf } from "./stored-retention-count.rules.ts";

/** Each table with one row or more for every metered event of the kind. */
const METERED_KIND_BY_TABLE: ReadonlyMap<string, UsageCategory> = new Map<string, UsageCategory>([
  ["trace_summaries", "spans"],
  ["stored_spans", "spans"],
  ["evaluation_runs", "evaluations"],
  ["simulation_runs", "scenarios"],
  ["experiment_runs", "experiments"],
]);
export const METERED_TABLES: readonly string[] = [...METERED_KIND_BY_TABLE.keys()];

/** The meter keeps 13 months; its first, partly deleted day is left out. */
const METER_MONTHS = 13;

export function meteredKindOf(table: string): UsageCategory | "not_metered" {
  return METERED_KIND_BY_TABLE.get(table) ?? "not_metered";
}

export function firstMeteredDay({ nowMs }: { nowMs: number }): string {
  return Temporal.Instant.fromEpochMilliseconds(nowMs)
    .toZonedDateTimeISO("UTC")
    .toPlainDate()
    .subtract({ months: METER_MONTHS })
    .add({ days: 1 })
    .toString();
}

/**
 * Today and the setting's last day are left out: rows are still arriving or rightly expiring. A
 * row of the day before counts as the day's, as an event is metered when it arrives. A day whose
 * events all started earlier still reads as gone: a gone day is one to check, not proof.
 */
export function goneDaysOf({
  metered,
  storedDays,
  settingDays,
  nowMs,
}: {
  metered: readonly Readonly<{ day: string; count: number }>[];
  storedDays: ReadonlySet<number>;
  settingDays: number;
  nowMs: number;
}): StoredRetentionGone {
  const today = dayNumberOf(nowMs);
  const kept = metered
    .map(({ day, count }) => ({
      day,
      count,
      number: dayNumberOf(Temporal.Instant.from(`${day}T00:00:00Z`).epochMilliseconds),
    }))
    .filter(({ number }) => number < today)
    .filter(
      ({ number }) => settingDays === INDEFINITE_RETENTION_DAYS || number > today - settingDays,
    );
  const gone = kept
    .filter(({ number }) => !storedDays.has(number) && !storedDays.has(number - 1))
    .toSorted((left, right) => left.number - right.number);
  return {
    meteredDays: kept.length,
    goneDays: gone.length,
    goneEvents: gone.reduce((total, { count }) => total + count, 0),
    firstGoneDay: gone.at(0)?.day ?? null,
    lastGoneDay: gone.at(-1)?.day ?? null,
  };
}
