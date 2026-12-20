import type { EvaluatorCardChart } from "./evaluator-cards.ts";

/** A click on an evaluator card's chart, and which chart the card draws. */
export type EvaluationDrilldown = {
  evaluatorId: string;
  groupKey?: string;
  date?: string;
  startDate?: string;
  endDate?: string;
  chart: EvaluatorCardChart;
};

const PASSED_KEYS = new Set(["passed", "true", "positive", "1"]);
const FAILED_KEYS = new Set(["failed", "false", "negative", "0"]);

/**
 * The trace explorer query for a clicked data point: the evaluator's processed results, narrowed
 * to the clicked verdict on a verdict card or the clicked label on a label card.
 */
export function traceExplorerQuery(params: EvaluationDrilldown): string {
  const filterParams: Record<string, string | string[]> = {
    [`evaluation_run.${params.evaluatorId}`]: ["processed"],
  };

  if (params.chart === "verdict" && params.groupKey) {
    if (PASSED_KEYS.has(params.groupKey)) {
      filterParams[`evaluation_passed.${params.evaluatorId}`] = "1";
    } else if (FAILED_KEYS.has(params.groupKey)) {
      filterParams[`evaluation_passed.${params.evaluatorId}`] = "0";
    }
  } else if (params.chart === "label" && params.groupKey) {
    filterParams[`evaluation_label.${params.evaluatorId}`] = params.groupKey;
  }

  if (params.startDate && params.endDate) {
    filterParams.startDate = params.startDate;
    filterParams.endDate = params.endDate;
  }

  // A whole address rather than a merge: none of this page's parameters mean anything there.
  return Object.entries(filterParams)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(
          Array.isArray(value) ? value.join(",") : value,
        )}`,
    )
    .join("&");
}
