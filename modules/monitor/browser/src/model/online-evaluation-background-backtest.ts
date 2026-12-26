/**
 * A backtest the worker judges in the background (ADR-284), pure: when a run is one, what is asked
 * before it starts, and how its progress and its end read.
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import type {
  OnlineEvaluationBacktestRun,
  OnlineEvaluationBacktestRunStartInput,
} from "@langwatch/evaluation-contract";
import { judgeAsSaved } from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import { format, Temporal, toDate } from "@langwatch/time";

import {
  agreementLineOf,
  answerTallyLineOf,
  traceAgreementLineOf,
} from "./online-evaluation-backtest.ts";
import { testCostWordsOf, type TestEstimate } from "./online-evaluation-test-range.ts";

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

/** The rows the pane's own requests ask for: the ones it showed a cost for, 100 at most. */
export function paneLimitOf(size: number): number {
  return Math.min(size, PANE_MAX_ROWS);
}

/** Whether the worker may still judge rows of the run. */
export function isBacktestActive(
  run: Pick<OnlineEvaluationBacktestRun, "status"> | undefined,
): boolean {
  return run?.status === "running" || run?.status === "stopping";
}

/** What a long run is expected to cost, that it is free, or that its cost is not known (yet). */
function longCostWordsOf({
  size,
  estimate: { costPerCallUsd, isCounting = false },
}: {
  size: number;
  estimate: TestEstimate;
}): string {
  if (costPerCallUsd === undefined) {
    return isCounting ? "Counting the cost." : "The cost of this judge is not known.";
  }
  const cost = testCostWordsOf({ count: size, costPerCallUsd });
  return cost === "" ? "This judge costs nothing." : `Costs ${cost}.`;
}

/** What a member confirms before a background backtest: its size, its cost, and that it goes on. */
export function backgroundConfirmWordsOf({
  size,
  isAtMost,
  noun,
  estimate,
}: {
  size: number;
  /** Whether fewer rows may be there: past traces, or a dataset that could not be counted. */
  isAtMost: boolean;
  noun: string;
  estimate: TestEstimate;
}): Readonly<{ title: string; description: string }> {
  return {
    title: `Run the judge on ${isAtMost ? "up to " : ""}${COUNT.format(size)} ${noun}?`,
    description: `${longCostWordsOf({ size, estimate })} It runs in the background, so you can leave this page.`,
  };
}

/** Object keys in one order: a stored judge comes back with its settings in another. */
function inKeyOrder(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

/** What makes two drafts judge alike: the level, the query, and the judge a save would write. */
function judgeKeyOf({
  level,
  query,
  ...judge
}: Pick<
  OnlineEvaluationBacktestRunStartInput["draft"],
  "level" | "query" | "evaluatorType" | "settings" | "engine" | "code"
>): string {
  const asSaved = judgeAsSaved({ ...judge, isDecisionModel: isDecisionModelId });
  return JSON.stringify([level, query.trim(), asSaved], inKeyOrder);
}

/** "Backtest started 24 Dec, 14:02", and whether another draft than the one shown was judged. */
export function backgroundHeadingOf({
  run: { startedAt, draft: judged },
  draft,
}: {
  run: Pick<OnlineEvaluationBacktestRun, "startedAt" | "draft">;
  draft: OnlineEvaluationBacktestRunStartInput["draft"];
}): string {
  const isOther = judged !== null && judgeKeyOf(judged) !== judgeKeyOf(draft);
  const start = format(toDate(Temporal.Instant.from(startedAt)), "d MMM, HH:mm");
  return isOther ? `Backtest of another draft, started ${start}` : `Backtest started ${start}`;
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

/** How the run's verdicts fell, in the words of a short run's tally. */
export function backgroundTallyLineOf({
  tally: { answers, scores },
}: Pick<OnlineEvaluationBacktestRun, "tally">): string {
  return answerTallyLineOf({
    answers: answers.map(({ count, ...answer }) => ({
      verdict: { ...answer, score: null },
      count,
    })),
    scores,
  });
}

/** Said once a run is over whose expected answers no verdict could be compared with. */
export function backgroundUncomparedLineOf(
  run: Pick<OnlineEvaluationBacktestRun, "status" | "judged" | "expectedColumn" | "agreement">,
): string {
  if (isBacktestActive(run) || run.judged === 0 || run.expectedColumn === null) return "";
  return run.agreement.compared === 0
    ? `No verdict could be compared with ${run.expectedColumn}.`
    : "";
}

/** How many verdicts match the expected column or the current version; "" when none compared. */
export function backgroundAgreementLineOf(
  run: Pick<OnlineEvaluationBacktestRun, "source" | "expectedColumn" | "agreement">,
): string {
  return run.source === "traces"
    ? traceAgreementLineOf(run)
    : agreementLineOf({ result: run, expectedColumn: run.expectedColumn ?? "" });
}
