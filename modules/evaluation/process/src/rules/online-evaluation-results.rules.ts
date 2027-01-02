/**
 * How the online evaluations list and Results tab cut a window into buckets and fold a bucket's
 * counts into a result. The memory twin buckets with the same functions the service fills with.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
import {
  redactSecretFragments,
  type OnlineEvaluationResultPoint,
  type OnlineEvaluationResults,
  type OnlineEvaluationResultTotals,
  type OnlineEvaluationSummaries,
} from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import { canReadEvaluationContent, type Protections } from "@langwatch/trace-contract";

import type {
  FailureReason,
  OnlineEvaluationResultBucket,
  OnlineEvaluationResultGranularity,
  OnlineEvaluationScoreSpread,
} from "../repositories/online-evaluation-results.repository.ts";
import { toLabelShares } from "./monitor-label-distribution.rules.ts";

const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
/** Calendar days the list reports, today included. */
export const SUMMARY_DAYS = 7;
/** Labels the list names before grouping the rest, as the performance strip does. */
export const SUMMARY_LABELS_SHOWN = 5;
/** Labels the Results tab's share chart names before grouping the rest. */
export const RESULTS_LABELS_SHOWN = 10;
export const SCORE_HISTOGRAM_BINS = 10;
/** Error texts, and apart from them skip texts, the Results tab names. */
export const FAILURE_REASONS_SHOWN = 5;
/** A stored error or skip text longer than this is cut, and ends in an ellipsis. */
export const FAILURE_REASON_MAX_CHARS = 200;

/** The log reference a judge failure ends with: one per result, so reasons group without it. */
export const LOG_REFERENCE_RE2 = " ?[(]reference [A-Za-z0-9_]+[)]";
const LOG_REFERENCE = new RegExp(LOG_REFERENCE_RE2, "g");

/**
 * A stored error or skip text as the Results tab shows it: log reference, key and token text taken
 * out first, then trimmed and cut past the shown length. Rows written before redaction read safe.
 */
export function failureReasonTextOf(text: string): string {
  const chars = Array.from(redactSecretFragments(text.replace(LOG_REFERENCE, "")).trim());
  return chars.length > FAILURE_REASON_MAX_CHARS
    ? `${chars.slice(0, FAILURE_REASON_MAX_CHARS).join("")}…`
    : chars.join("");
}

/**
 * Raw texts read per status: redaction and truncation merge texts after the read, so the query
 * keeps more than are shown or a merged reason could lose to one counted whole.
 */
export function rawFailureReasonsLimitOf({ shown }: { shown: number }): number {
  return Math.max(shown * 20, 100);
}

/** A skip's stored code as a field: none for another status, or a row older than the code. */
export function skipCodeFieldOf({
  status,
  reason,
}: {
  status: string;
  reason: string | null | undefined;
}): { skipCode?: string } {
  return status === "skipped" && reason ? { skipCode: reason } : {};
}

/** An error's stored cause as a field: none for another status, or a row stored without one. */
export function failureCauseFieldOf({
  status,
  reason,
}: {
  status: string;
  reason: string | null | undefined;
}): { failureCause?: string } {
  return status === "error" && reason ? { failureCause: reason } : {};
}

/**
 * Stored texts counted as the Results tab shows them: texts that read the same once redacted
 * and cut become one reason with their counts summed, the most frequent `limit` of each kind first.
 */
export function shownFailureReasons({
  stored,
  limit,
}: {
  stored: FailureReason[];
  limit: number;
}): FailureReason[] {
  const merged = new Map<string, FailureReason>();
  for (const reason of stored) {
    const message = failureReasonTextOf(reason.message);
    const key = `${reason.status}\u0000${message}`;
    const known = merged.get(key);
    merged.set(key, {
      status: reason.status,
      message,
      count: (known?.count ?? 0) + reason.count,
      ...skipCodeFieldOf({ status: reason.status, reason: known?.skipCode ?? reason.skipCode }),
    });
  }
  const byStatus = (status: FailureReason["status"]) =>
    [...merged.values()]
      .filter((reason) => reason.status === status)
      .toSorted(
        (left, right) => right.count - left.count || (left.message < right.message ? -1 : 1),
      )
      .slice(0, limit);
  return [...byStatus("error"), ...byStatus("skipped")];
}

/** Up to this long a window reads by the hour; up to {@link DAY_GRANULARITY_MAX_DAYS} by day. */
const HOUR_GRANULARITY_MAX_MS = 2 * DAY_MS;
const DAY_GRANULARITY_MAX_DAYS = 92;

type BucketCounts = Omit<OnlineEvaluationResultBucket, "monitorId" | "start" | "version">;

/**
 * The reader's time zone, or UTC when it names none ClickHouse and Temporal both know. An
 * offset such as `+03:00` is a valid Temporal zone but no ClickHouse one, so it reads as UTC.
 */
export function resultTimeZone(timeZone: string | undefined): string {
  if (!timeZone || !/^[A-Za-z]/.test(timeZone)) return "UTC";
  try {
    Temporal.Now.instant().toZonedDateTimeISO(timeZone);
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** Hours for up to two days, days for up to 92, weeks beyond. */
export function granularityFor({
  startMs,
  endMs,
}: {
  startMs: number;
  endMs: number;
}): OnlineEvaluationResultGranularity {
  const length = endMs - startMs;
  if (length <= HOUR_GRANULARITY_MAX_MS) return "hour";
  if (length <= DAY_GRANULARITY_MAX_DAYS * DAY_MS) return "day";
  return "week";
}

const zoned = (ms: number, timeZone: string) =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);

/** The start of the bucket holding `ms`: the hour, the day, or the week from Monday. */
export function bucketStartOf({
  ms,
  granularity,
  timeZone,
}: {
  ms: number;
  granularity: OnlineEvaluationResultGranularity;
  timeZone: string;
}): number {
  const at = zoned(ms, timeZone);
  switch (granularity) {
    case "hour": {
      // The hour of the run's own wall clock, so the start never lies after the run.
      const offsetMs = at.offsetNanoseconds / 1_000_000;
      return ms - ((((ms + offsetMs) % HOUR_MS) + HOUR_MS) % HOUR_MS);
    }
    case "day":
      return at.startOfDay().epochMilliseconds;
    case "week":
      return at
        .startOfDay()
        .subtract({ days: at.dayOfWeek - 1 })
        .startOfDay().epochMilliseconds;
  }
}

/** Every bucket start that overlaps `[startMs, endMs)`, oldest first. */
export function bucketStartsIn({
  startMs,
  endMs,
  granularity,
  timeZone,
}: {
  startMs: number;
  endMs: number;
  granularity: OnlineEvaluationResultGranularity;
  timeZone: string;
}): number[] {
  const starts: number[] = [];
  let at = bucketStartOf({ ms: startMs, granularity, timeZone });
  while (at < endMs) {
    starts.push(at);
    at = nextBucketStart({ start: at, granularity, timeZone });
  }
  return starts;
}

const BUCKET_LENGTH_MS: Record<OnlineEvaluationResultGranularity, number> = {
  hour: HOUR_MS,
  day: DAY_MS,
  week: 7 * DAY_MS,
};

/**
 * The bucket after `start`, found with the rule that buckets a run, so a half-hour offset change
 * (Australia/Lord_Howe) never leaves a run's bucket off the grid.
 */
function nextBucketStart({
  start,
  granularity,
  timeZone,
}: {
  start: number;
  granularity: OnlineEvaluationResultGranularity;
  timeZone: string;
}): number {
  const halfStep = BUCKET_LENGTH_MS[granularity] / 2;
  // A bucket is never shorter than half its usual length, so four half steps always reach the next.
  for (let probe = start + halfStep; probe <= start + 4 * halfStep; probe += halfStep) {
    const next = bucketStartOf({ ms: probe, granularity, timeZone });
    if (next > start && next <= probe) return next;
  }
  return start + 2 * halfStep;
}

/** The list's window: from the start of the day six days back to now, in the reader's zone. */
export function summaryWindow({ nowMs, timeZone }: { nowMs: number; timeZone: string }): {
  start: number;
  end: number;
} {
  const start = zoned(nowMs, timeZone)
    .startOfDay()
    .subtract({ days: SUMMARY_DAYS - 1 })
    .startOfDay().epochMilliseconds;
  return { start, end: nowMs };
}

/** Whether an evaluation judges traces as they arrive, so one that arrived too late is missed. */
export function judgesArrivingTraces(
  monitor: Pick<MonitorWithEvaluator, "enabled" | "executionMode" | "level">,
): boolean {
  return monitor.enabled && monitor.executionMode === "ON_MESSAGE" && monitor.level !== "batch";
}

const EMPTY_COUNTS: BucketCounts = {
  runs: 0,
  errors: 0,
  skipped: 0,
  passed: 0,
  passCount: 0,
  matched: 0,
  scoreSum: 0,
  scoreCount: 0,
  labelCounts: {},
  costUsd: 0,
  costCount: 0,
  judgeInputTokens: 0,
  judgeCacheReadTokens: 0,
  firstRunAt: Number.POSITIVE_INFINITY,
  lastRunAt: Number.NEGATIVE_INFINITY,
  lastJudgedAt: Number.NEGATIVE_INFINITY,
};

/** The counts of several buckets added together. */
export function sumCounts(buckets: readonly BucketCounts[]): BucketCounts {
  return buckets.reduce<BucketCounts>((sum, bucket) => {
    // No prototype: a label named `constructor` or `__proto__` counts like any other.
    const labelCounts: Record<string, number> = Object.assign(Object.create(null), sum.labelCounts);
    for (const [label, count] of Object.entries(bucket.labelCounts)) {
      labelCounts[label] = (labelCounts[label] ?? 0) + count;
    }
    return {
      runs: sum.runs + bucket.runs,
      errors: sum.errors + bucket.errors,
      skipped: sum.skipped + bucket.skipped,
      passed: sum.passed + bucket.passed,
      passCount: sum.passCount + bucket.passCount,
      matched: sum.matched + bucket.matched,
      scoreSum: sum.scoreSum + bucket.scoreSum,
      scoreCount: sum.scoreCount + bucket.scoreCount,
      labelCounts,
      costUsd: sum.costUsd + bucket.costUsd,
      costCount: sum.costCount + bucket.costCount,
      judgeInputTokens: sum.judgeInputTokens + bucket.judgeInputTokens,
      judgeCacheReadTokens: sum.judgeCacheReadTokens + bucket.judgeCacheReadTokens,
      firstRunAt: Math.min(sum.firstRunAt, bucket.firstRunAt),
      lastRunAt: Math.max(sum.lastRunAt, bucket.lastRunAt),
      lastJudgedAt: Math.max(sum.lastJudgedAt, bucket.lastJudgedAt),
    };
  }, EMPTY_COUNTS);
}

/** Run-weighted rates over the counts; a rate nothing was counted for is null, never 0. */
export function totalsOf({
  counts,
  labelsShown,
}: {
  counts: BucketCounts;
  labelsShown: number;
}): OnlineEvaluationResultTotals {
  return {
    runs: counts.runs,
    errors: counts.errors,
    skipped: counts.skipped,
    passed: counts.passed,
    passCount: counts.passCount,
    matched: counts.matched,
    passRate: counts.passCount > 0 ? counts.passed / counts.passCount : null,
    scoreCount: counts.scoreCount,
    meanScore: counts.scoreCount > 0 ? counts.scoreSum / counts.scoreCount : null,
    labels: toLabelShares({
      counts: new Map(Object.entries(counts.labelCounts)),
      shown: labelsShown,
    }),
    costUsd: counts.costCount > 0 ? counts.costUsd : null,
  };
}

/** The share of judge input tokens the prompt cache served; null when no run recorded any. */
export function promptCacheShareFieldOf(counts: BucketCounts): { promptCacheShare: number | null } {
  if (counts.judgeInputTokens <= 0) return { promptCacheShare: null };
  return {
    promptCacheShare: Math.min(1, counts.judgeCacheReadTokens / counts.judgeInputTokens),
  };
}

/** A pass or fail answer leads, then a score, then the labels; null before any result. */
export function metricOf(totals: OnlineEvaluationResultTotals): OnlineEvaluationResults["metric"] {
  if (totals.passCount > 0) return "pass_rate";
  if (totals.scoreCount > 0) return "score";
  if (totals.labels.length > 0) return "label";
  return null;
}

/** One point per bucket start, the buckets that start there added; a start without any is zero. */
export function pointsOver({
  starts,
  buckets,
  labelsShown,
}: {
  starts: readonly number[];
  buckets: readonly OnlineEvaluationResultBucket[];
  labelsShown: number;
}): OnlineEvaluationResultPoint[] {
  const byStart = new Map<number, OnlineEvaluationResultBucket[]>();
  for (const bucket of buckets) {
    byStart.set(bucket.start, [...(byStart.get(bucket.start) ?? []), bucket]);
  }
  // A bucket a zone's clock change put off the grid still gets its point.
  const everyStart = [...new Set([...starts, ...byStart.keys()])].toSorted((a, b) => a - b);
  return everyStart.map((start) => ({
    start,
    ...totalsOf({ counts: sumCounts(byStart.get(start) ?? []), labelsShown }),
  }));
}

export function groupBuckets<Key>({
  buckets,
  keyOf,
}: {
  buckets: readonly OnlineEvaluationResultBucket[];
  keyOf: (bucket: OnlineEvaluationResultBucket) => Key;
}): Map<Key, OnlineEvaluationResultBucket[]> {
  const groups = new Map<Key, OnlineEvaluationResultBucket[]>();
  for (const bucket of buckets) {
    const key = keyOf(bucket);
    groups.set(key, [...(groups.get(key) ?? []), bucket]);
  }
  return groups;
}

/** The Results tab's chart split by evaluator version, the one that ran first in front. */
export function versionsOf({
  buckets,
  starts,
}: {
  buckets: readonly OnlineEvaluationResultBucket[];
  starts: readonly number[];
}): OnlineEvaluationResults["versions"] {
  return [...groupBuckets({ buckets, keyOf: (bucket) => bucket.version }).entries()]
    .map(([version, versionBuckets]) => {
      const counts = sumCounts(versionBuckets);
      return {
        version,
        firstRunAt: counts.firstRunAt,
        lastRunAt: counts.lastRunAt,
        totals: totalsOf({ counts, labelsShown: RESULTS_LABELS_SHOWN }),
        series: pointsOver({
          starts: starts.filter((start) => versionBuckets.some((bucket) => bucket.start === start)),
          buckets: versionBuckets,
          labelsShown: RESULTS_LABELS_SHOWN,
        }),
      };
    })
    .toSorted((left, right) => left.firstRunAt - right.firstRunAt);
}

/**
 * Days the evaluation could run in the window: from the later of the window start and its
 * creation to the end, never under one day so a new evaluation's first hour is not multiplied.
 */
export function activeDays({
  startMs,
  endMs,
  createdAtMs,
}: {
  startMs: number;
  endMs: number;
  createdAtMs: number;
}): number {
  return Math.max(1, (endMs - Math.max(startMs, createdAtMs)) / DAY_MS);
}

/** Ten equal bins from the lowest to the highest score; one bin when every score is the same. */
export function scoreHistogramOf(
  spread: OnlineEvaluationScoreSpread | null,
): OnlineEvaluationResults["scoreHistogram"] {
  if (!spread) return null;
  const { min, max, counts } = spread;
  if (max === min) {
    const count = counts.reduce((sum, value) => sum + value, 0);
    return { min, max, bins: [{ from: min, to: max, count }] };
  }
  const width = (max - min) / counts.length;
  return {
    min,
    max,
    bins: counts.map((count, index) => ({
      from: min + index * width,
      to: index === counts.length - 1 ? max : min + (index + 1) * width,
      count,
    })),
  };
}

/** What the answer says it left out for a reader who may not see captured content or costs. */
export function hiddenFieldsOf(protections: Protections): {
  contentHidden?: true;
  costHidden?: true;
} {
  return {
    ...(canReadEvaluationContent(protections) ? {} : { contentHidden: true }),
    ...(protections.canSeeCosts === true ? {} : { costHidden: true }),
  };
}

const withoutCost = <Totals extends OnlineEvaluationResultTotals>(totals: Totals): Totals => ({
  ...totals,
  costUsd: null,
});

/** The list for a caller without `cost:view`: every cost reads null, as on a trace (ADR-245). */
export function withoutCostSummaries(
  summaries: OnlineEvaluationSummaries,
): OnlineEvaluationSummaries {
  return {
    ...summaries,
    evaluations: summaries.evaluations.map((summary) => ({
      ...summary,
      totals: withoutCost(summary.totals),
      days: summary.days.map(withoutCost),
      costPerDayUsd: null,
    })),
  };
}

/** The Results tab for a caller without `cost:view`: every cost reads null. */
export function withoutCostResults(results: OnlineEvaluationResults): OnlineEvaluationResults {
  return {
    ...results,
    totals: withoutCost(results.totals),
    series: results.series.map(withoutCost),
    versions: results.versions.map((version) => ({
      ...version,
      totals: withoutCost(version.totals),
      series: version.series.map(withoutCost),
    })),
  };
}
