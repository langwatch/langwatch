import { Cron } from "croner";

import { fromDate, type Instant, toDate } from "./zoned.ts";

/**
 * The first instant strictly after `after` that `cron` names, read in the IANA
 * `timezone` so it tracks DST.
 */
export function nextCronFireAt({
  cron,
  timezone,
  after,
}: {
  cron: string;
  timezone: string;
  after: Instant;
}): Instant {
  const next = new Cron(cron, { timezone }).nextRun(toDate(after));
  if (!next) {
    throw new Error(
      `nextCronFireAt: cron "${cron}" (tz "${timezone}") has no run after ${after.toString()}`,
    );
  }
  return fromDate(next);
}

/**
 * The latest `count` instants at or before `atOrBeforeMs` (epoch milliseconds) that `cron`
 * names in `timezone`, newest first.
 */
export function cronFireTimesAtOrBefore({
  cron,
  timezone,
  atOrBeforeMs,
  count,
}: {
  cron: string;
  timezone: string;
  atOrBeforeMs: number;
  count: number;
}): number[] {
  // croner reads its reference to the second and returns runs strictly before it.
  const reference = new Date(Math.floor(atOrBeforeMs / 1000) * 1000 + 1000);
  return new Cron(cron, { timezone }).previousRuns(count, reference).map((run) => run.getTime());
}
