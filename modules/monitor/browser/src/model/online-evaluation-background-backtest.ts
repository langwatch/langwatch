/**
 * A backtest the worker judges in the background (ADR-284), pure: when a run is one, what is asked
 * before it starts, and how its progress and its end read.
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import type { OnlineEvaluationBacktestRun } from "@langwatch/evaluation-contract";
import { format, Temporal, toDate } from "@langwatch/time";

import { agreementLineOf, traceAgreementLineOf } from "./online-evaluation-backtest.ts";

/** The most rows the pane judges with its own requests; a longer run goes to the background. */
const PANE_MAX_ROWS = 100;

const COUNT = new Intl.NumberFormat("en-US");

/** How many rows a run is over: the picked count, or every row of a smaller dataset. */
export function backtestSizeOf({
  limit,
  rowCount,
}: {
  limit: number;
  rowCount?: number | undefined;
}): number {
  return Math.min(limit, rowCount ?? limit);
}

export function isBackgroundSize(size: number): boolean {
  return size > PANE_MAX_ROWS;
}

/** The rows the pane's own requests may ask for: never more than a run of the pane may hold. */
export function paneLimitOf({ limit, size }: { limit: number; size: number }): number {
  return isBackgroundSize(size) ? limit : Math.min(limit, PANE_MAX_ROWS);
}

/** Whether the worker may still judge rows of the run. */
export function isBacktestActive(
  run: Pick<OnlineEvaluationBacktestRun, "status"> | undefined,
): boolean {
  return run?.status === "running" || run?.status === "stopping";
}

/** What a member confirms before a background backtest: its size, its cost, and that it goes on. */
export function backgroundConfirmWordsOf({
  source,
  size,
  noun,
  cost,
}: {
  source: OnlineEvaluationBacktestRun["source"];
  size: number;
  noun: string;
  /** "" when a call has no price. */
  cost: string;
}): Readonly<{ title: string; description: string }> {
  const upTo = source === "traces" ? "up to " : "";
  const price = cost === "" ? "The cost of this judge is not known." : `Costs ${cost}.`;
  return {
    title: `Run the judge on ${upTo}${COUNT.format(size)} ${noun}?`,
    description: `${price} It runs in the background, so you can leave this page.`,
  };
}

/** "Backtest started 24 Dec, 14:02", so an earlier run is not read as the draft's. */
export function backgroundHeadingOf({
  startedAt,
}: Pick<OnlineEvaluationBacktestRun, "startedAt">): string {
  return `Backtest started ${format(toDate(Temporal.Instant.from(startedAt)), "d MMM, HH:mm")}`;
}

/** How far the run got, and how many of its rows failed. */
export function backgroundProgressLineOf({
  run: { status, judged, total, errors, spentBudget },
  noun,
}: {
  run: Pick<OnlineEvaluationBacktestRun, "status" | "judged" | "total" | "errors" | "spentBudget">;
  noun: string;
}): string {
  const count = `${COUNT.format(judged)} of ${COUNT.format(total)} ${noun}`;
  const reached = {
    running: `${count} judged so far. You can leave this page.`,
    stopping: `${count} judged. Stopping after the ones under way.`,
    finished: `${count} judged.`,
    stopped: spentBudget === null ? `Stopped. ${count} judged.` : `${count} judged.`,
    failed: `${count} judged.`,
  }[status];
  return errors > 0 ? `${reached} ${COUNT.format(errors)} failed.` : reached;
}

/** How many verdicts match the expected column or the current version; "" when none compared. */
export function backgroundAgreementLineOf(
  run: Pick<OnlineEvaluationBacktestRun, "source" | "expectedColumn" | "agreement">,
): string {
  return run.source === "traces"
    ? traceAgreementLineOf(run)
    : agreementLineOf({ result: run, expectedColumn: run.expectedColumn ?? "" });
}
