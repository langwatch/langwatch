/**
 * What the Insights inbox says of a board's daily run that failed or never finished:
 * one quiet sentence per board, gone once a later run ends well. Pure.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import type { InsightBoardDailyRun } from "@langwatch/insight-contract";
import { differenceInCalendarDays, format } from "@langwatch/time";

import { failureWordsOf, filedSentence, runTimeWords } from "./daily-run.ts";

export type DailyRunNotice = Readonly<{
  /** The board pointer's kind and id, one notice per board. */
  key: string;
  text: string;
}>;

/** "Today's daily run", "Yesterday's daily run" or "The daily run on Oct 3", in the run's zone. */
function runOn({ at, now, timezone }: { at: number; now: number; timezone: string }) {
  const zone = { timeZone: timezone };
  const daysAgo = differenceInCalendarDays(now, at, zone);
  if (daysAgo === 0) return { subject: "Today's daily run", on: "" };
  if (daysAgo === 1) return { subject: "Yesterday's daily run", on: "" };
  return { subject: "The daily run", on: ` on ${format(at, "MMM d", zone)}` };
}

type Ended = { at: number; happened: string; filedCount: number };

/** What went wrong, as "… timed out", and when it last started, for a board that is on. */
function whatHappened({ setting }: InsightBoardDailyRun): Ended | null {
  if (setting.lostRun) {
    return { at: setting.lostRun.startedAt, happened: "never finished", filedCount: 0 };
  }
  const { lastRun } = setting;
  if (lastRun?.outcome !== "failed") return null;
  const { at, filedCount } = lastRun;
  return { at, happened: failureWordsOf(lastRun).happened, filedCount };
}

/**
 * One notice per board whose daily run is on and whose newest run failed or never finished:
 * "Yesterday's daily run for Costs timed out. Nothing was filed; it runs again around 09:00
 * UTC." A run that filed, found nothing new or was skipped says nothing here.
 */
export function dailyRunNotices({
  runs,
  now,
}: {
  runs: readonly InsightBoardDailyRun[];
  now: number;
}): DailyRunNotice[] {
  return runs.flatMap((run) => {
    const { board, setting } = run;
    const ended = setting.state === "on" ? whatHappened(run) : null;
    if (ended === null) return [];
    const { settings } = setting;
    const { subject, on } = runOn({ at: ended.at, now, timezone: settings?.timezone ?? "UTC" });
    const next = settings ? `it runs again ${runTimeWords(settings)}` : "the next run tries again";
    const text = `${subject} for ${board.name}${on} ${ended.happened}. ${filedSentence(ended)}; ${next}.`;
    return [{ key: `${board.kind}:${board.id}`, text }];
  });
}
