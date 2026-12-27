/**
 * How the usage report spells a figure on the wire (ADR-156, section 10): a counted figure under
 * its lifetime and windowed keys, a rung of getting started as its day, and the timestamp shape.
 */

import { Temporal } from "@langwatch/time";

/** One answer, taken lifetime and from each window's start; empty where its count failed. */
export interface Windowed<T> {
  readonly lifetime: readonly T[];
  readonly sevenDays: readonly T[];
  readonly twentyEightDays: readonly T[];
}

/** Where a lifetime total already had a name on the wire before the windows existed. */
const LIFETIME_KEYS: Readonly<Record<string, string>> = {
  traces: "totalTraces",
  scenario_runs: "totalScenarioEvents",
  batch_evaluations: "batchEvaluations",
  dataset_records: "datasetRecords",
  langy_active_users: "langy_users",
};

/** One figure under its three dictionary keys, each left out where it was not counted. */
export function windowed<T>(
  key: string,
  answer: Windowed<T>,
  pick: (count: T) => number | undefined,
): Record<string, number> {
  const stretches = [
    [LIFETIME_KEYS[key] ?? key, answer.lifetime],
    [`${key}_7d`, answer.sevenDays],
    [`${key}_28d`, answer.twentyEightDays],
  ] as const;
  const figures: Record<string, number> = {};
  for (const [name, [counted]] of stretches) {
    const figure = counted === undefined ? undefined : pick(counted);
    if (figure !== undefined) figures[name] = figure;
  }
  return figures;
}

/** The figures of one answer, or none where its count failed. */
export function whereCounted<T, F extends object>(
  [counted]: readonly T[],
  figures: (counted: T) => F,
): F | Record<string, never> {
  return counted === undefined ? {} : figures(counted);
}

/** The wire's timestamp shape: ISO 8601 with milliseconds, as the report has always sent. */
export function iso(epochMilliseconds: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMilliseconds).toString({
    fractionalSecondDigits: 3,
  });
}

/** A rung of getting started: the day it was reached, or null on the wire where it never was. */
export function rung(
  key: string,
  epochMilliseconds: number | undefined,
): Record<string, string | null> {
  return { [key]: epochMilliseconds === undefined ? null : iso(epochMilliseconds) };
}
