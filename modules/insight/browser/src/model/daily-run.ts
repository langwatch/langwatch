/**
 * A board's daily run as its person reads it: the choices a run takes, the words for when it runs,
 * how the last one ended, and which run Run now follows to its deadline. Pure, so all views agree.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import {
  DEFAULT_INSIGHT_RUN_MAX_INSIGHTS,
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  INSIGHT_RUN_FAILURE_REASONS,
  INSIGHT_RUN_MAX_INSIGHTS_CHOICES,
  INSIGHT_RUN_RECORDED_SKIP_REASONS,
  INSIGHT_SCHEDULE_SKIPPED_DAYS_BEFORE_OFF,
  type InsightDailyRunSetting,
  type InsightRunFailureReason,
  type InsightRunRetiredReason,
  type InsightRunSettings,
  type InsightRunSkipReason,
  type InsightScheduleOffReason,
} from "@langwatch/insight-contract";
import { differenceInCalendarDays, format, toZonedDateTime } from "@langwatch/time";

export type InsightLastRun = NonNullable<InsightDailyRunSetting["lastRun"]>;

/** Every hour of the day; a run starts at a minute within the one chosen. */
export const RUN_HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour);

/** The start of a working day where the reader is. */
const DEFAULT_RUN_HOUR = 9;

/** Few on purpose: a run that files many is a feed nobody reads. */
export const RUN_MAXIMUMS = INSIGHT_RUN_MAX_INSIGHTS_CHOICES;

/** The zones offered beside the reader's own, west to east: a list a person can scan. */
const COMMON_ZONES = [
  "America/Los_Angeles",
  "America/New_York",
  "America/Sao_Paulo",
  "UTC",
  "Europe/London",
  "Europe/Amsterdam",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
] as const;

/** What a board starts with when it is turned on for the first time. */
export function defaultRunSettings({ timezone }: { timezone: string }): InsightRunSettings {
  return {
    hour: DEFAULT_RUN_HOUR,
    timezone,
    maxInsights: DEFAULT_INSIGHT_RUN_MAX_INSIGHTS,
  };
}

/** A maximum the schedule takes, or the default for a value it does not. */
export function runMaximum(value: number): InsightRunSettings["maxInsights"] {
  return RUN_MAXIMUMS.find((maximum) => maximum === value) ?? DEFAULT_INSIGHT_RUN_MAX_INSIGHTS;
}

/** "09:00": the hour as a clock shows it. */
export function hourWords(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** "Amsterdam time", from "Europe/Amsterdam"; UTC is its own name. */
function zoneName(zone: string): string {
  const place = zone.slice(zone.lastIndexOf("/") + 1).replaceAll("_", " ");
  return place === "UTC" || place === "GMT" ? "UTC" : `${place} time`;
}

/** "UTC+2", "UTC-7", "UTC+5:30": the zone's offset at one moment. */
function zoneOffset({ zone, now }: { zone: string; now: number }): string {
  const [hours = "", minutes = "00"] = toZonedDateTime(now, { timeZone: zone }).offset.split(":");
  const whole = `${hours.slice(0, 1)}${Number(hours.slice(1))}`;
  return `UTC${whole}${minutes === "00" ? "" : `:${minutes}`}`;
}

/** "Amsterdam time (UTC+2)": a zone as the picker lists it. */
export function zoneLabel({ zone, now }: { zone: string; now: number }): string {
  const name = zoneName(zone);
  return name === "UTC" ? name : `${name} (${zoneOffset({ zone, now })})`;
}

/** The reader's own zone and the common ones; a run set to any other zone keeps it listed. */
export function zoneChoices({ own, current }: { own: string; current: string }): {
  own: string;
  others: string[];
} {
  const others: string[] = COMMON_ZONES.filter((zone) => zone !== own);
  if (current !== own && !others.includes(current)) others.unshift(current);
  return { own, others };
}

/** "around 09:00 Amsterdam time": a run starts at a minute within its hour, so never "at". */
export function runTimeWords({ hour, timezone }: Pick<InsightRunSettings, "hour" | "timezone">) {
  return `around ${hourWords(hour)} ${zoneName(timezone)}`;
}

/** The sentence under the control's title: when the run reads the board and how much it files. */
export function scheduleWords({
  settings,
  hasWidgets,
}: {
  settings: InsightRunSettings;
  hasWidgets: boolean;
}): string {
  if (!hasWidgets) {
    return "This board has no widgets, so Langy has nothing to read. Add a widget and the next run reads it.";
  }
  const most = settings.maxInsights === 1 ? "1 insight" : `${settings.maxInsights} insights`;
  return `Langy reads this board for you every day ${runTimeWords(settings)} and files what stands out, at most ${most} per run.`;
}

/**
 * Why a run never reached Langy, in a person's words. One per skip reason the contract lists,
 * retired ones included: a run recorded before a reason retired still says why it did not run.
 */
export const SKIP_REASON_WORDS: Record<InsightRunSkipReason | InsightRunRetiredReason, string> = {
  flag_off: "Insights is off for this project",
  project_unavailable: "this project takes no daily runs",
  user_missing: "your account was not found",
  no_access: "you do not have access to analytics in this project",
  langy_off: "Langy is not available to you in this project",
  organization_unconfirmed:
    "nobody in this organization has confirmed their email address yet; confirm yours in Settings > Security",
  board_deleted: "this board could not be found",
  board_unreadable: "this board cannot be read in this project, or is no longer offered",
  board_empty: "this board had no widgets Langy can read",
  template_board: "Langy could not read From LangWatch boards then",
};

/** "09:12" for a run today, "Oct 3" for an earlier one, read in the run's own zone. */
export function runWhen({
  at,
  now,
  timezone,
}: {
  at: number;
  now: number;
  timezone: string;
}): string {
  const zone = { timeZone: timezone };
  return differenceInCalendarDays(now, at, zone) === 0
    ? format(at, "HH:mm", zone)
    : format(at, "MMM d", zone);
}

/**
 * Why the system turned a board's daily run off, as its person reads it. One sentence per
 * reason the contract lists; the last run's own line says the rest.
 */
export const OFF_REASON_WORDS: Record<InsightScheduleOffReason, string> = {
  board_deleted: "Turned off because this board could not be found.",
  skipped_days: `Turned off after ${INSIGHT_SCHEDULE_SKIPPED_DAYS_BEFORE_OFF} days in a row without a run. Turn it on to try again.`,
  member_removed: "Turned off when you left the organisation. Turn it on to start again.",
  project_archived: "Turned off when this project was archived.",
};

/** The parts a line has words for, joined; a part with nothing to say is null. */
function joined(parts: readonly (string | null)[], separator: string): string {
  return parts.filter((part) => part !== null).join(separator);
}

/**
 * "filed 2 new, seen again 1": what a run did, or why it had nothing to do. Null when the run
 * could not read what it filed and saw nothing again: then there is nothing sure to say.
 */
function ranWords({ filedCount, renewedCount, reason, queries }: InsightLastRun): string | null {
  // The project took no trace, so the run ended before Langy was asked.
  if (reason === "no_new_traces") return "no new traces, so Langy was not asked";
  const words = joined(
    [
      filedCount === 0 ? null : filedWords({ filedCount }),
      renewedCount > 0 ? `seen again ${renewedCount}` : null,
    ],
    ", ",
  );
  if (words !== "") return words;
  // A run that confirmed no query read nothing sure of the day, so it never says it was quiet.
  return filedCount === null || isNoneConfirmed(queries) ? null : "nothing new";
}

/** Whether the run counted its queries and none is known to have worked. */
function isNoneConfirmed(queries: InsightLastRun["queries"]): boolean {
  return queries !== undefined && queries.tried - queries.failed - queries.unconfirmed === 0;
}

/**
 * "1 of 3 queries failed, 1 couldn't be confirmed": the counts kept apart, so a quiet line never
 * reads as fully checked. With no known total: "2 queries failed, others couldn't be confirmed".
 * "couldn't confirm that any query worked" when none is known to have, and "no query was run"
 * when none was tried. Null when every query worked, or the run did not count them.
 */
function queryWords({ queries }: Pick<InsightLastRun, "queries">): string | null {
  if (!queries) return null;
  const { tried, failed, unconfirmed, isTriedUnknown } = queries;
  if (tried === 0 && !isTriedUnknown) return "no query was run";
  if (isNoneConfirmed(queries)) return "couldn't confirm that any query worked";
  if (failed === 0 && unconfirmed === 0) return null;
  const unsure = "couldn't be confirmed";
  if (isTriedUnknown) {
    if (failed === 0) return `some queries ${unsure}`;
    return `${failed} ${failed === 1 ? "query" : "queries"} failed, others ${unsure}`;
  }
  const of = `of ${tried} ${tried === 1 ? "query" : "queries"}`;
  if (failed === 0) return `${unconfirmed} ${of} ${unsure}`;
  return joined(
    [`${failed} ${of} failed`, unconfirmed > 0 ? `${unconfirmed} ${unsure}` : null],
    ", ",
  );
}

/**
 * "nothing was filed", or "filed 2 new": a run that failed or was skipped may have filed some
 * before it ended. Null when what it filed is not known, so no line claims anything of it.
 */
function filedWords({ filedCount }: Pick<InsightLastRun, "filedCount">): string | null {
  if (filedCount === null) return null;
  return filedCount > 0 ? `filed ${filedCount} new` : "nothing was filed";
}

/** "Nothing was filed; the next run tries again": a sentence of what it filed and what is next. */
export function filedSentence({
  filedCount,
  next,
}: Pick<InsightLastRun, "filedCount"> & { next: string }): string {
  const words = joined([filedWords({ filedCount }), next], "; ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** Why a run was skipped; a reason the contract does not list says what is sure. */
function skipWords({ reason, filedCount }: InsightLastRun): string {
  const known = INSIGHT_RUN_RECORDED_SKIP_REASONS.find((skipReason) => skipReason === reason);
  if (!known) return filedWords({ filedCount }) ?? "it did not finish";
  const why = SKIP_REASON_WORDS[known];
  return filedCount === 0 ? why : joined([why, filedWords({ filedCount })], "; ");
}

function failedTail(run: Pick<InsightLastRun, "filedCount">): string {
  return joined([filedWords(run), "the next run tries again"], ", ");
}

/**
 * Why a run that reached Langy failed, named for its person: `verb` leads the board's
 * line, `cause` follows it there, `happened` ends "The run …" wherever one run is told of.
 */
type FailureWords = Readonly<{ verb: string; cause: string | null; happened: string }>;

export const FAILURE_WORDS: Record<InsightRunFailureReason, FailureWords> = {
  timeout: { verb: "Timed out", cause: null, happened: "timed out" },
  needs_input: {
    verb: "Stopped",
    cause: "Langy asked a question nobody was there to answer",
    happened: "stopped at a question nobody was there to answer",
  },
  turn_failed: {
    verb: "Failed",
    cause: "Langy's turn ended in an error",
    happened: "failed: Langy's turn ended in an error",
  },
  turn_stopped: {
    verb: "Stopped",
    cause: "Langy's turn was stopped before it finished",
    happened: "was stopped before it finished",
  },
  bad_output: {
    verb: "Failed",
    cause: "Langy couldn't read the board's data, or gave no answer to file",
    happened: "couldn't read the board's data, or gave no answer to file",
  },
  finding_has_url: {
    verb: "Failed",
    cause: "a finding held a web address, which a run never files",
    happened: "was refused: a finding held a web address",
  },
  brief_changed: {
    verb: "Failed",
    cause: "the board changed as the run started",
    happened: "was interrupted: the board changed as it started",
  },
  rate_limited: {
    verb: "Failed",
    cause: "Langy was too busy to take the run",
    happened: "failed: Langy was too busy to take it",
  },
  error: { verb: "Failed", cause: "the run hit an error", happened: "hit an error" },
};

/** A failed run's words; a reason the contract does not list says only that it failed. */
export function failureWordsOf({ reason }: Pick<InsightLastRun, "reason">): FailureWords {
  const known = INSIGHT_RUN_FAILURE_REASONS.find((failure) => failure === reason);
  return known ? FAILURE_WORDS[known] : { verb: "Failed", cause: null, happened: "failed" };
}

/** " after 25 min": how long a timed-out run waited, when its start is kept and was not lost. */
function waitedWords({ at, startedAt }: Pick<InsightLastRun, "at" | "startedAt">): string {
  if (startedAt === undefined) return "";
  const waited = at - startedAt;
  if (waited <= 0 || waited >= INSIGHT_DAILY_RUN_EXPIRY_MS) return "";
  return ` after ${Math.max(1, Math.round(waited / 60_000))} min`;
}

/** "Timed out 09:37 after 25 min · nothing was filed, the next run tries again", and the rest. */
function failedWords({ lastRun, when }: { lastRun: InsightLastRun; when: string }): string {
  const { verb, cause } = failureWordsOf(lastRun);
  const waited = lastRun.reason === "timeout" ? waitedWords(lastRun) : "";
  const tail = cause === null ? failedTail(lastRun) : `${cause}; ${failedTail(lastRun)}`;
  return `${verb} ${when}${waited} · ${tail}`;
}

/**
 * The line under the schedule for a run that started longer ago than a run may take and
 * recorded nothing: it never finished, and the next run records it. It may have filed some, so
 * the line says nothing of that.
 */
export function lostRunWords({
  lostRun,
  now,
  timezone,
}: {
  lostRun: { startedAt: number };
  now: number;
  timezone: string;
}): string {
  const when = runWhen({ at: lostRun.startedAt, now, timezone });
  return `Started ${when}, never finished · ${failedTail({ filedCount: null })}`;
}

/**
 * The line under the schedule: what the last run did. A run that never reached Langy says
 * "Did not run" and why, so an empty inbox is an answer and not a question. A failed run names
 * its cause; "nothing new" is kept for a run that read the board and found nothing.
 */
export function lastRunWords({
  lastRun,
  now,
  timezone,
}: {
  lastRun: InsightLastRun | null;
  now: number;
  /** The zone the run is set to, so its time reads beside its hour. */
  timezone: string;
}): string {
  if (!lastRun) return "No run yet.";
  const when = runWhen({ at: lastRun.at, now, timezone });
  if (lastRun.outcome === "filed" || lastRun.outcome === "nothing") {
    return joined([`Ran ${when}`, ranWords(lastRun), queryWords(lastRun)], " · ");
  }
  if (lastRun.outcome === "failed") return failedWords({ lastRun, when });
  // One that filed something, or may have, ended part of the way or was refused before it started.
  const verb = lastRun.filedCount === 0 ? "Did not run" : "Ended";
  return `${verb} ${when} · ${skipWords(lastRun)}`;
}

/** What a person is told when the run they asked for ended with no conversation to open. */
export function requestedRunEndWords(lastRun: InsightLastRun): string {
  if (lastRun.outcome === "filed" || lastRun.outcome === "nothing") {
    const said = joined([ranWords(lastRun), queryWords(lastRun)], "; ");
    return `${joined(["The run ended", said === "" ? null : said], ": ")}.`;
  }
  if (lastRun.outcome === "failed") {
    const { happened } = failureWordsOf(lastRun);
    const after = filedSentence({ ...lastRun, next: "the next run tries again" });
    return `The run ${happened}. ${after}.`;
  }
  const ended = lastRun.filedCount === 0 ? "did not start" : "ended";
  return `The run ${ended}: ${skipWords(lastRun)}.`;
}

/**
 * What a Run now waits for: the run its request named, or another with a known start after the
 * request that settled in Langy, never a lost run or one with no start kept; see ADR-004. Once
 * the verdict is owed (`owedSince`), it must have started before that instant.
 */
export function requestedRunOf({
  setting,
  requestId,
  requestedAt,
  owedSince = Number.POSITIVE_INFINITY,
}: {
  setting: InsightDailyRunSetting;
  /** What the server answered Run now with. */
  requestId: string;
  /** When the server recorded the request, on the clock that stamps a run's start. */
  requestedAt: number;
  /** When the verdict is owed, on that same server clock: the request's expiry. */
  owedSince?: number;
}): { conversationId: string | null; settled?: InsightLastRun } | undefined {
  const { runInFlight, lastRun } = setting;
  if (
    runInFlight &&
    (runInFlight.runId === requestId ||
      (runInFlight.startedAt >= requestedAt && runInFlight.startedAt < owedSince))
  ) {
    return { conversationId: runInFlight.conversationId };
  }
  const startedAt = lastRun?.startedAt;
  const settledInLangy =
    lastRun?.conversationId != null &&
    startedAt != null &&
    startedAt >= requestedAt &&
    startedAt < owedSince;
  if (lastRun && (lastRun.runId === requestId || settledInLangy)) {
    return { conversationId: lastRun.conversationId, settled: lastRun };
  }
  return undefined;
}

/** What the deadline's read shows of the request. */
export type DeadlineRead =
  | { kind: "run"; run: NonNullable<ReturnType<typeof requestedRunOf>> }
  /** No run for the request shows: whether one took it is unknown. */
  | { kind: "none" }
  /** Only a run that started after the deadline: it says nothing of the request. */
  | { kind: "unrelated" };

/** The deadline's read, told apart: the request's run, no run, or a later run that is not it. */
export function deadlineReadOf(request: {
  setting: InsightDailyRunSetting;
  requestId: string;
  requestedAt: number;
}): DeadlineRead {
  // The deadline on the server's clock, the one that stamps a run's start: a browser clock
  // that runs fast or slow must not move which runs count.
  const owedSince = request.requestedAt + INSIGHT_DAILY_RUN_EXPIRY_MS;
  const run = requestedRunOf({ ...request, owedSince });
  if (run) return { kind: "run", run };
  return requestedRunOf(request) ? { kind: "unrelated" } : { kind: "none" };
}
