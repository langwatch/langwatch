/**
 * The daily cap's arithmetic: the UTC day a hold counts toward, when the day ends, and nano-USD.
 * Pure. ADR-241.
 */
import { Temporal } from "@langwatch/time";

const DAY_MS = 86_400_000;
const NANO_PER_USD = 1_000_000_000;

/** How long a hold counts against the cap when its worker never settles it. */
export const DAILY_CAP_HOLD_TTL_MS = 15 * 60_000;

/** How long after its day ends a run held that day may still write its cost row. */
export const DAILY_CAP_LATE_SETTLE_MS = 60 * 60_000;

/** How far back a seed marks cost ids counted, so a retry of a recent run is not counted twice. */
export const DAILY_CAP_RECENT_SPEND_MS = 60 * 60_000;

/** How long a capped-fact claim waits for its fact before another refusal may claim it. */
export const DAILY_CAP_FACT_CLAIM_TTL_MS = 5 * 60_000;

/** Why a run past the cap was not judged, as the skipped run records it. */
export const DAILY_CAP_SKIP = {
  reason: "daily_cap_reached",
  details:
    "Skipped: this online evaluation reached its daily cap. It runs again from 00:00 UTC, or sooner if the cap is raised.",
} as const;

/** The UTC day an instant falls on: its first millisecond, its end and its YYYY-MM-DD name. */
export type DailyCapDay = Readonly<{ day: string; startsAt: number; endsAt: number }>;

export function dailyCapDayOf(nowMs: number): DailyCapDay {
  const startsAt = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const day = Temporal.Instant.fromEpochMilliseconds(startsAt).toString().slice(0, 10);
  return { day, startsAt, endsAt: startsAt + DAY_MS };
}

export function toNanoUsd(usd: number): number {
  return Math.max(0, Math.round(usd * NANO_PER_USD));
}

export function fromNanoUsd(nanoUsd: number): number {
  return nanoUsd / NANO_PER_USD;
}
