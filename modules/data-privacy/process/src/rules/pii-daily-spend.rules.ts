/**
 * The most the PII redaction model may cost an organization with `pii.readAround` in a day, and
 * what a call reserves of it. Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { Temporal } from "@langwatch/time";

/** 0.90 USD: 27.90 USD in a month of 31 days. */
export const PII_DAILY_LIMIT_NANO_USD = 900_000_000;

/** Twice the dearest day seen per character, 1.10 USD per million, so most calls settle lower. */
const RESERVED_NANO_USD_PER_CHARACTER = 2_200;

/** The least a call reserves: about 5 seconds, a cold start included. */
const MIN_RESERVED_NANO_USD = 500_000;

export function piiCallReservationNanoUsd({ characters }: { characters: number }): number {
  return Math.max(MIN_RESERVED_NANO_USD, characters * RESERVED_NANO_USD_PER_CHARACTER);
}

/** The UTC day `now` falls in, as `2026-12-22`. */
export function utcDayOf(now: number): string {
  return Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO("UTC")
    .toPlainDate()
    .toString();
}
