/**
 * The daily checks of an online evaluation's judge: when each runs, what a thumbs down says about a
 * verdict, and which judges a stronger model can judge again. Pure. ADR-283.
 * @see modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
import { createHash } from "node:crypto";

import type { OnlineEvaluationStoredVerdict } from "@langwatch/evaluation-contract";
import { isJudgeEngine } from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

import { type BackfillTarget, backfillEligibilityOf } from "./evaluation-backfill.rules.ts";
import { resolvedVersionOf } from "./evaluation-resolved-version.rules.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const DAILY_CHECK_TICK_MS = HOUR_MS;
/** The first hours of the UTC day the checks are spread over. */
export const DAILY_CHECK_SPREAD_HOURS = 6;
/** How long checks and answers are kept. */
export const DAILY_CHECK_KEPT_MS = 90 * DAY_MS;
export const THUMBS_CHECK_WINDOW_MS = 30 * DAY_MS;
export const THUMBS_CHECK_MAX_TRACES = 500;
/** The days of answers the agreement counts. */
export const REJUDGE_AGREEMENT_DAYS = 7;
/** Failed calls in a row after which a day's judging again ends. */
export const REJUDGE_MAX_FAILURES = 3;
export const REJUDGE_TIME_LIMIT_MS = 4 * 60 * 1000;
/** The error text kept beside a failed call. */
export const REJUDGE_ERROR_MAX = 500;
/** A judge call where no recent result says how long one is. */
export const REJUDGE_TYPICAL_INPUT_TOKENS = 1_750;
export const REJUDGE_TYPICAL_OUTPUT_TOKENS = 150;

/** Whether the day has reached the hour this evaluation is checked from. */
export function isDailyCheckDue({
  monitorId,
  nowMs,
}: {
  monitorId: string;
  nowMs: number;
}): boolean {
  const hash = createHash("sha256").update(monitorId).digest().readUInt32BE(0);
  return Math.floor((nowMs % DAY_MS) / HOUR_MS) >= hash % DAILY_CHECK_SPREAD_HOURS;
}

/** The daily checks follow evaluations that run on arriving traces; a batch has its own windows. */
export function isCheckedDaily(
  monitor: Pick<MonitorWithEvaluator, "enabled" | "executionMode" | "level">,
): boolean {
  return monitor.enabled && monitor.executionMode === "ON_MESSAGE" && monitor.level !== "batch";
}

/** The UTC day before the named one: its results are complete. */
export function dayBefore(day: string): { startMs: number; endMs: number } {
  const endMs = Temporal.PlainDate.from(day).toZonedDateTime("UTC").epochMilliseconds;
  return { startMs: endMs - DAY_MS, endMs };
}

/** How many of the thumbs down the judge failed too; a result with no pass or fail says neither. */
export function thumbsTallyOf(verdicts: Iterable<OnlineEvaluationStoredVerdict>): {
  compared: number;
  agreed: number;
} {
  const compared = [...verdicts].filter(
    ({ status, passed }) => status === "processed" && passed !== null,
  );
  return { compared: compared.length, agreed: compared.filter(({ passed }) => !passed).length };
}

export type RejudgeEligibility =
  | Readonly<{ kind: "eligible"; target: BackfillTarget; isCategory: boolean }>
  | Readonly<{ kind: "not_offered" }>;

const NOT_OFFERED: RejudgeEligibility = { kind: "not_offered" };

/**
 * A judge that gives a pass, a fail or a category on one trace. A score differs a little on every
 * call, and a conversation is no longer the one that was judged.
 */
export function rejudgeEligibilityOf(monitor: MonitorWithEvaluator): RejudgeEligibility {
  const { engine } = resolvedVersionOf(monitor);
  if (!engine || !isJudgeEngine(engine) || engine.resultType === "score") return NOT_OFFERED;
  const eligibility = backfillEligibilityOf(monitor);
  if (eligibility.kind === "refused" || eligibility.target.byConversation) return NOT_OFFERED;
  return {
    kind: "eligible",
    target: eligibility.target,
    isCategory: engine.resultType === "category",
  };
}
