/**
 * The words the Results tab's Batches section shows for each window of a batch-level evaluation:
 * when it covered and how far it got. Pure. ADR-261.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import type { OnlineEvaluationBatch } from "@langwatch/evaluation-contract";
import { batchItemOf, type BatchSchedule, periodNounOf } from "@langwatch/monitor-contract/draft";
import { Temporal } from "@langwatch/time";

const count = (value: number) => value.toLocaleString("en-US");

/** The tone a window's status is drawn in. */
export type BatchTone = "green" | "orange" | "red" | "blue";

export type BatchStatusWords = Readonly<{
  badge: string;
  tone: BatchTone;
  /** How far it got, or for a failed window the reason it stopped. */
  line: string;
}>;

/** The reason a failed window shows when it recorded none. */
const UNKNOWN_FAILURE = "Stopped before it finished";

/**
 * The header over how far each window got: the items its counts are in, by what each window ran
 * on. A window that kept none counts as the query reads now, and windows that differ name both.
 */
export function batchItemsHeaderOf({
  query,
  batches,
}: {
  query: string | null | undefined;
  batches: readonly Pick<OnlineEvaluationBatch, "item">[];
}): string {
  const now = batchItemOf(query ?? undefined) === "conversation" ? "conversation" : "trace";
  const items = new Set(batches.map(({ item = now }) => item));
  if (items.size > 1) return "Traces or conversations";
  return items.has("conversation") ? "Conversations" : "Traces";
}

/** A window's status in one line: how many of its matches were judged, or why it stopped. */
export function batchStatusOf({ batch }: { batch: OnlineEvaluationBatch }): BatchStatusWords {
  const nOfM = batch.resultsGone
    ? `${count(batch.sent)} of ${count(batch.matched)} sent, results no longer kept`
    : `${count(batch.judged)} of ${count(batch.matched)} judged`;
  const skipped = batch.skipped > 0 ? `, ${count(batch.skipped)} skipped` : "";
  const failed = batch.failed > 0 ? `, ${count(batch.failed)} failed with an error` : "";
  const errors = `${skipped}${failed}`;
  switch (batch.status) {
    case "running":
      return {
        badge: "Judging",
        tone: "blue",
        line: `Judging, ${count(batch.judged)}${judgingTotalOf(batch)} so far`,
      };
    case "judged":
      return { badge: "Judged", tone: "green", line: `${nOfM}${errors}` };
    case "capped":
      return { badge: "Capped", tone: "orange", line: `Capped, ${nOfM}${errors}` };
    case "limited":
      return { badge: "Limited", tone: "orange", line: `Limited, ${nOfM}${errors}` };
    case "failed":
      return { badge: "Failed", tone: "red", line: batch.error ?? UNKNOWN_FAILURE };
  }
}

/** " of N" while the window's total is known, else nothing: a window still matching has none. */
function judgingTotalOf(batch: Pick<OnlineEvaluationBatch, "judged" | "matched">): string {
  return batch.matched > 0 && batch.matched >= batch.judged ? ` of ${count(batch.matched)}` : "";
}

function formatterOf(timeZone: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", ...options });
}

/** "18 Dec, 13:00 to 14:00" within a day, else "17 Dec, 00:00 to 18 Dec, 00:00". */
export function batchWindowOf({
  batch,
  timeZone,
}: {
  batch: Pick<OnlineEvaluationBatch, "periodStart" | "periodEnd">;
  timeZone: string;
}): string {
  const day = formatterOf(timeZone, { day: "numeric", month: "short" });
  const time = formatterOf(timeZone, { hour: "2-digit", minute: "2-digit" });
  const start = `${day.format(batch.periodStart)}, ${time.format(batch.periodStart)}`;
  const sameDay = day.format(batch.periodStart) === day.format(batch.periodEnd - 1);
  const isMidnight = time.format(batch.periodEnd) === "00:00";
  const end =
    sameDay && !isMidnight
      ? time.format(batch.periodEnd)
      : `${day.format(batch.periodEnd)}, ${time.format(batch.periodEnd)}`;
  return `${start} to ${end}`;
}

/** The dates of the latest batch Test it reads, such as "18 Dec, 13:00 to 14:00". */
export function testBatchLineOf({
  window,
  timeZone,
}: {
  window: Readonly<{ from: string; to: string }>;
  timeZone: string;
}): string {
  const period = {
    periodStart: Temporal.Instant.from(window.from).epochMilliseconds,
    periodEnd: Temporal.Instant.from(window.to).epochMilliseconds,
  };
  return batchWindowOf({ batch: period, timeZone });
}

/** What the section says before the first window: the last full period, within a minute. */
export function noBatchYetOf({
  schedule,
  isEnabled,
}: {
  schedule: BatchSchedule | null;
  isEnabled: boolean;
}): string {
  if (!isEnabled) return "No batches yet. Resume the evaluation to run its first batch.";
  const period = schedule ? periodNounOf(schedule) : "batch";
  const window = period === "batch" ? "its latest window" : `the last full ${period}`;
  return `No batches yet. The first batch runs within a minute, over ${window}.`;
}
