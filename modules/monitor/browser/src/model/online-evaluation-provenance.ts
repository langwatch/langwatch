/**
 * Who created an online evaluation, when, and when it last judged a trace: the list's
 * answer to an evaluation nobody remembers setting up.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { format, formatDistanceStrict } from "@langwatch/time";

/** "Created by Ana on 3 Dec 2026", "Created 3 Dec 2026", or null; the day in the project's zone. */
export function createdWordsOf({
  createdByName,
  createdAt,
  timeZone,
}: {
  createdByName: string | null;
  createdAt: number | null;
  timeZone: string;
}): string | null {
  const on = createdOnOf({ createdAt, timeZone });
  if (createdByName && on) return `Created by ${createdByName} on ${on}`;
  if (createdByName) return `Created by ${createdByName}`;
  return on ? `Created ${on}` : null;
}

/** The day it was created, "3 Dec 2026", in the project's zone; null when unknown. */
export function createdOnOf({
  createdAt,
  timeZone,
}: {
  createdAt: number | null;
  timeZone: string;
}): string | null {
  return createdAt === null ? null : format(createdAt, "d MMM yyyy", { timeZone });
}

/** "2 hours ago"; null when it has not run in the window or the server did not say. */
export function lastRunAgoOf({
  lastRunAt,
  now,
}: {
  lastRunAt: number | null | undefined;
  now: number;
}): string | null {
  if (lastRunAt === null || lastRunAt === undefined) return null;
  return formatDistanceStrict(lastRunAt, now, { addSuffix: true });
}

/** An evaluation that judges arriving traces is quiet after two days without a run. */
const QUIET_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * "No results since 21 Dec" for an evaluation whose traces stopped coming; null while it still
 * runs, never ran, is not on, or runs on a schedule.
 */
export function quietSinceWordsOf({
  lastRunAt,
  enabled,
  level,
  now,
  timeZone,
}: {
  lastRunAt: number | null | undefined;
  enabled: boolean;
  level: string | undefined;
  now: number;
  timeZone: string;
}): string | null {
  if (!enabled || level === "batch" || !lastRunAt || now - lastRunAt < QUIET_AFTER_MS) return null;
  return `No results since ${format(lastRunAt, "d MMM", { timeZone })}`;
}
