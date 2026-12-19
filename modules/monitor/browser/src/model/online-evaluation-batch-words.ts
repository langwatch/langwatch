/**
 * The words the Results tab's Batches section shows for each window of a batch-level evaluation:
 * when it covered and how far it got. Pure. ADR-261.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import type { OnlineEvaluationBatch } from "@langwatch/evaluation-contract";

import { batchItemOf, periodNounOf, type BatchSchedule } from "./online-evaluation-batch.ts";

const count = (value: number) => value.toLocaleString("en-US");

/** The tone a window's status is drawn in. */
export type BatchTone = "green" | "orange" | "red" | "blue";

export type BatchStatusWords = Readonly<{
  badge: string;
  tone: BatchTone;
  line: string;
  /** The error a failed window stopped on. */
  error?: string | undefined;
}>;

/** A window's status in one line, naming its items as `items` ("traces") where a noun is needed. */
export function batchStatusOf({
  batch,
  items,
}: {
  batch: OnlineEvaluationBatch;
  items: string;
}): BatchStatusWords {
  const nOfM = `${count(batch.judged)} of ${count(batch.matched)} judged`;
  const errors = batch.failed > 0 ? `, ${count(batch.failed)} failed with an error` : "";
  switch (batch.status) {
    case "running":
      return {
        badge: "Judging",
        tone: "blue",
        line: `Judging, ${count(batch.judged)} of ${count(batch.matched)} so far`,
      };
    case "judged":
      return { badge: "Judged", tone: "green", line: `${nOfM}${errors}` };
    case "capped":
      return { badge: "Capped", tone: "orange", line: `Capped, ${nOfM}${errors}` };
    case "limited":
      return {
        badge: "Limited",
        tone: "orange",
        line: `Limited to the first ${count(batch.sent)} ${items}, ${nOfM}${errors}`,
      };
    case "failed":
      return { badge: "Failed", tone: "red", line: "Failed", error: batch.error ?? undefined };
  }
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

/** The items a batch-level statement judges, as a plural noun. */
export function batchItemsNounOf(statement: string | null | undefined): string {
  return batchItemOf(statement ?? undefined) === "conversation" ? "conversations" : "traces";
}
