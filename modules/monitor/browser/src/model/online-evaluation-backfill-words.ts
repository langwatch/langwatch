/**
 * What a member reads about a backfill: its preview, how far it got and why it ended. Pure.
 * ADR-277. @see modules/monitor/specs/online-evaluation-backfill-screens.feature
 */
import {
  ONLINE_EVALUATION_BACKFILL_MAX_JUDGED,
  type OnlineEvaluationBackfill,
  type OnlineEvaluationBackfillPreview,
  type OnlineEvaluationBackfillRefusal,
} from "@langwatch/evaluation-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { Temporal } from "@langwatch/time";

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
/** How far above the estimate the amount starts, so a slightly dearer trace does not stop it. */
const AMOUNT_HEADROOM = 1.2;
const DAY_MS = 86_400_000;
/** How long the card of an ended backfill stays on the page. */
const ENDED_CARD_MS = 7 * DAY_MS;
const DEFAULT_DAYS_BACK = 30;
const RESULTS_REFRESH_MS = 10_000;
/** How long after a backfill ends its last results may arrive: a judge call takes up to 2 min. */
const RESULTS_SETTLE_MS = 3 * 60_000;

type Unit = OnlineEvaluationBackfillPreview["unit"];

function unitsOf({ unit, count }: { unit: Unit; count: number }): string {
  return `${COUNT.format(count)} ${unit}${count === 1 ? "" : "s"}`;
}

export function amountText(amount: number): string {
  return amount > 0 && amount < 0.01 ? "under $0.01" : USD.format(amount);
}

/** How many will be judged; a count from a sample never reads as exact. */
export function toJudgeText({
  toJudge,
  storedTraces,
  unit,
}: Pick<OnlineEvaluationBackfillPreview, "toJudge" | "storedTraces" | "unit">): string {
  const { count, precision } = toJudge;
  if (precision === "about") return `About ${unitsOf({ unit, count })}`;
  if (precision === "exact") return unitsOf({ unit, count });
  const stored = unitsOf({ unit: "trace", count: storedTraces });
  return unit === "trace"
    ? `Fewer than ${COUNT.format(count)} of ${stored}`
    : `Fewer than ${unitsOf({ unit, count })} in ${stored}`;
}

export function costText({
  paysJudge,
  estimatedCostUsd,
  toJudge,
}: Pick<OnlineEvaluationBackfillPreview, "paysJudge" | "estimatedCostUsd" | "toJudge">): string {
  if (!paysJudge) return "Free";
  if (estimatedCostUsd === null) return "Not known";
  if (estimatedCostUsd > 0 && estimatedCostUsd < 0.01) return "Under $0.01";
  if (toJudge.precision === "fewer_than") return `At most about ${amountText(estimatedCostUsd)}`;
  return `About ${amountText(estimatedCostUsd)}`;
}

/** The amount the field starts at; empty when the cost is not known. */
export function suggestedAmountOf(
  preview: Pick<OnlineEvaluationBackfillPreview, "estimatedCostUsd"> | undefined,
): string {
  const cost = preview?.estimatedCostUsd;
  if (cost === null || cost === undefined) return "";
  return Math.max(0.01, Math.ceil(cost * AMOUNT_HEADROOM * 100) / 100).toFixed(2);
}

/** The amount typed in the field; null when it is not one. */
export function amountOf(text: string): number | null {
  const amount = Number(text);
  return text.trim() !== "" && Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** What a member should know before starting it, one line each. */
export function previewNotesOf(preview: OnlineEvaluationBackfillPreview): string[] {
  const units = `${preview.unit}s`;
  const notes: string[] = [];
  if (preview.alreadyJudged > 0) {
    const have = preview.alreadyJudged === 1 ? "has" : "have";
    const about = preview.toJudge.precision === "exact" ? "" : "About ";
    const judged = unitsOf({ unit: preview.unit, count: preview.alreadyJudged });
    notes.push(
      `${about}${judged} already ${have} a result and ${have === "has" ? "is" : "are"} left as is.`,
    );
  }
  if (preview.mostlyJudgedByAnotherVersion) {
    notes.push(
      `Most of these ${units} have a good result from an earlier version. They are judged again because the evaluation changed.`,
    );
  }
  if (preview.isOverLimit) {
    notes.push(
      `One backfill judges up to ${COUNT.format(ONLINE_EVALUATION_BACKFILL_MAX_JUDGED)} ${units}, the newest first. Start another one after it for the rest.`,
    );
  }
  if (preview.paysJudge && preview.costPerCallUsd === null) {
    notes.push(
      "The price of this judge is not known. A judge that reports no cost is not stopped by the amount.",
    );
  }
  return notes;
}

/** Whether a start was refused because the evaluation is no longer the one that was counted. */
export function isChangedSincePreview(error: unknown): boolean {
  return readHandledError(error)?.code === "online_evaluation_backfill_changed";
}

const REFUSALS: Record<OnlineEvaluationBackfillRefusal, string> = {
  off: "Resume the evaluation to backfill it",
  not_on_arrival: "Only an evaluation of new traces can be backfilled",
  no_query: "Save the evaluation in the editor to backfill it",
  outdated_query: "Save the evaluation again to backfill it",
  batch_level: "A batch evaluation cannot be backfilled",
  runs_after_another: "An evaluation that waits for another one cannot be backfilled",
  pii_price_not_accepted: "An admin has to accept the price of PII checks before a backfill",
};

export function refusalText(refusal: OnlineEvaluationBackfillRefusal): string {
  return REFUSALS[refusal];
}

/** The first day offered: 30 days back in the viewer's time zone. */
export function defaultBackfillDay({
  nowMs,
  timeZone,
}: {
  nowMs: number;
  timeZone: string;
}): string {
  return dayIn({ ms: nowMs - DEFAULT_DAYS_BACK * DAY_MS, timeZone });
}

export function dayIn({ ms, timeZone }: { ms: number; timeZone: string }): string {
  return Temporal.Instant.fromEpochMilliseconds(ms)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString();
}

/** The day's first moment in the viewer's time zone; undefined while no full date is typed. */
export function startOfDay({
  day,
  timeZone,
}: {
  day: string;
  timeZone: string;
}): number | undefined {
  if (!/^[12]\d{3}-\d{2}-\d{2}$/.test(day)) return undefined;
  try {
    return Temporal.PlainDate.from(day).toZonedDateTime(timeZone).epochMilliseconds;
  } catch {
    return undefined;
  }
}

function shortDay({ ms, timeZone }: { ms: number; timeZone: string }): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(ms);
}

export type BackfillCardWords = Readonly<{
  title: string;
  /** Counts, how far back it is and what it spent. */
  line: string;
  /** Why it ended early and what to do; undefined while it runs or when it is done. */
  reason?: string;
  tone: "blue" | "green" | "orange" | "red";
  /** 0 to 100 while it runs; null once it ended. */
  percent: number | null;
}>;

/** The card's words; null when there is no backfill, or its last one ended over a week ago. */
export function backfillCardOf({
  backfill,
  nowMs,
  timeZone,
}: {
  backfill: OnlineEvaluationBackfill | null | undefined;
  nowMs: number;
  timeZone: string;
}): BackfillCardWords | null {
  if (!backfill) return null;
  if (backfill.finishedAt !== null && nowMs - backfill.finishedAt > ENDED_CARD_MS) return null;
  const from = shortDay({ ms: backfill.from, timeZone });
  if (backfill.status === "running") {
    const title = `Backfilling from ${from}`;
    if (backfill.reachedAt === null) {
      return { title, line: "Starting, this takes up to a minute", tone: "blue", percent: 0 };
    }
    return {
      title,
      line: countsLineOf({ backfill, timeZone }),
      tone: "blue",
      percent: percentOf(backfill),
    };
  }
  const line = countsLineOf({ backfill, timeZone });
  const reason = endReasonOf(backfill);
  if (reason === undefined) {
    return { title: `Backfilled from ${from}`, line, tone: "green", percent: null };
  }
  return {
    title: "Backfill stopped",
    line,
    reason,
    tone: backfill.stopReason === "errors" ? "red" : "orange",
    percent: null,
  };
}

/** How often the page's results are read again: while a backfill adds to them, and just after. */
export function resultsRefreshMsOf({
  backfill,
  nowMs,
}: {
  backfill: Pick<OnlineEvaluationBackfill, "finishedAt"> | null | undefined;
  nowMs: number;
}): number | false {
  if (!backfill) return false;
  const isSettled = backfill.finishedAt !== null && nowMs - backfill.finishedAt > RESULTS_SETTLE_MS;
  return isSettled ? false : RESULTS_REFRESH_MS;
}

/** The share of the previewed count that settled; it is full only once the backfill is done. */
function percentOf(backfill: OnlineEvaluationBackfill): number {
  const settled = backfill.judged + backfill.skipped + backfill.failed;
  const expected = Math.max(backfill.expected, backfill.sent);
  return expected === 0 ? 0 : Math.min(99, (settled / expected) * 100);
}

function countsLineOf({
  backfill,
  timeZone,
}: {
  backfill: OnlineEvaluationBackfill;
  timeZone: string;
}): string {
  const { judged, skipped, failed, expected, spentUsd, limitUsd, reachedAt, status } = backfill;
  const isRunning = status === "running";
  const of = isRunning && expected > judged ? ` of about ${COUNT.format(expected)}` : "";
  const parts = [`${COUNT.format(judged)}${of} judged`];
  if (skipped > 0) parts.push(`${COUNT.format(skipped)} skipped`);
  if (failed > 0) parts.push(`${COUNT.format(failed)} failed with an error`);
  if (isRunning && reachedAt !== null) {
    parts.push(`back to ${shortDay({ ms: reachedAt, timeZone })}`);
  }
  if (spentUsd !== null && limitUsd !== null) {
    parts.push(`${amountText(spentUsd)} of ${amountText(limitUsd)} spent`);
  }
  return parts.join(" · ");
}

function endReasonOf({ stopReason, stopDetail }: OnlineEvaluationBackfill): string | undefined {
  switch (stopReason) {
    case null:
      return undefined;
    case "user":
      return "It was stopped. What it judged stays.";
    case "amount":
      return "It reached the amount it was allowed to spend. Start another one to go on.";
    case "budget":
      return stopDetail
        ? `The budget "${stopDetail}" is spent. Raise it, then start another one.`
        : "A budget is spent. Raise it, then start another one.";
    case "changed":
      return "The evaluation changed. Start another one to judge with it as it is now.";
    case "errors":
      return stopDetail
        ? `50 in a row failed with an error. Fix it, then start another one. The last error: ${stopDetail}`
        : "50 in a row failed with an error. Check the latest results, then start another one.";
    case "limit":
      return "It reached the most one backfill judges. Start another one to go on.";
    case "not_enabled":
      return "Online evaluations were turned off for this project.";
    case "off":
    case "removed":
      return "The evaluation was paused. Resume it, then start another one.";
    case "stalled":
      return "Nothing was judged for 45 minutes. Start another one to go on.";
  }
}
