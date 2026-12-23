/**
 * How one row of the online evaluations list reads beyond the shared result words: a topic
 * clustering evaluation's topics, the label strip, the judged count and the model's name.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import type { OnlineEvaluationResultTotals } from "@langwatch/evaluation-contract";
import {
  decisionModelPickerTitle,
  findDecisionModel,
  isOfferedDecisionModel,
  modelDisplayLabel,
} from "@langwatch/model-provider-contract";

import {
  formatCount,
  formatPercent,
  resultOf,
  type MatchReading,
  type ResultMetric,
  type WeekResult,
} from "./online-evaluation-results-words.ts";

/** Strip colours by rank, so neighbouring labels always differ; the grouped tail stays grey. */
const LABEL_COLORS = ["blue.solid", "green.solid", "orange.solid", "purple.solid", "teal.solid"];
const GROUPED_LABEL_COLOR = "gray.emphasized";

type Labels = OnlineEvaluationResultTotals["labels"];

/** Each label's share as one part of the bar, so a category evaluation reads as its split. */
export function labelStripOf(labels: Labels): WeekResult["bar"] {
  let rank = 0;
  return labels.map((entry) => ({
    ratio: entry.share,
    color: entry.grouped ? GROUPED_LABEL_COLOR : (LABEL_COLORS[rank++ % LABEL_COLORS.length] ?? ""),
  }));
}

/**
 * A topic clustering evaluation's week: how many topics it found and the largest one, never a
 * bare "Scenario Threads 51%". A grouped tail means there are more topics than the ones named.
 */
export function topicsResultOf(labels: Labels): WeekResult | null {
  const named = labels.filter((entry) => !entry.grouped);
  const leading = named[0];
  if (!leading) return null;
  const more = labels.some((entry) => entry.grouped);
  const topics = `${more ? "Over " : ""}${formatCount(named.length)} ${named.length === 1 && !more ? "topic" : "topics"}`;
  return {
    text: `${topics}, largest ${leading.label} (${formatPercent(leading.share)})`,
    bar: labelStripOf(labels),
    waiting: false,
  };
}

/** "592 judged", the count the week's result is over. */
export function judgedWordsOf(runs: number): string {
  return `${formatCount(runs)} judged`;
}

/** The mark every decision model's id carries after its provider. */
const DECISION_MODEL_MARK = "/decisions:";

/** Whether a stored id names a decision model we stopped offering, or one we do not know. */
export function isRetiredModel(modelId: string): boolean {
  const decision = findDecisionModel(modelId);
  return decision ? !isOfferedDecisionModel(decision) : modelId.includes(DECISION_MODEL_MARK);
}

/**
 * A model's name as a person reads it: LangWatch's own by product name, others bare, and a
 * retired decision model without its name or vendor.
 */
export function modelNameOf(modelId: string): string {
  if (isRetiredModel(modelId)) return "Model no longer offered";
  const decision = findDecisionModel(modelId);
  if (decision) return decisionModelPickerTitle(decision);
  return modelDisplayLabel({ fullModelId: modelId }) || modelId;
}

/**
 * What a week without results reads: an evaluation that is on waits for traces, one that is not
 * says whether a person turned it off or it was paused.
 */
export function idleWordsOf({
  enabled,
  autoPausedReason,
}: {
  enabled: boolean;
  autoPausedReason: string | null;
}): string {
  if (enabled) return "Waiting for traces";
  return `${autoPausedReason ? "Paused" : "Off"}, no results in the last 7 days`;
}

/** A row's result: its topics for topic clustering, each label's share for any other labels. */
export function rowResultOf({
  metric,
  totals,
  matches,
  level,
  isTopics,
}: {
  metric: ResultMetric;
  totals: OnlineEvaluationResultTotals;
  matches?: MatchReading | undefined;
  level?: string | undefined;
  isTopics: boolean;
}): WeekResult {
  if (metric === "label" && isTopics) {
    const topics = topicsResultOf(totals.labels);
    if (topics) return topics;
  }
  const result = resultOf({ metric, totals, matches, level });
  if (metric === "label" && totals.labels.length > 0) {
    return { ...result, bar: labelStripOf(totals.labels) };
  }
  return result;
}

/**
 * The two lines a row reads: the result's first clause ("94% pass"), then the rest of it
 * ("841 of 14,020 failed"), or how many it judged when the first clause says it all.
 */
export function resultLinesOf({ text, runs }: { text: string; runs: number }): {
  headline: string;
  detail: string;
} {
  const [headline = text, ...rest] = text.split(", ");
  return { headline, detail: rest.length > 0 ? rest.join(", ") : judgedWordsOf(runs) };
}

export type Trend = "up" | "down" | "neutral";

type DayFigures = Pick<OnlineEvaluationResultTotals, "passRate" | "meanScore">;

/** Each day's pass rate or mean score for the trend line; a day without one is left out. */
export function trendPointsOf({
  metric,
  days,
}: {
  metric: ResultMetric;
  days: readonly DayFigures[];
}): number[] {
  const figureOf = (day: DayFigures) => {
    if (metric === "pass_rate") return day.passRate;
    return metric === "score" ? day.meanScore : null;
  };
  return days.map(figureOf).filter((value): value is number => value !== null);
}

/** Whether the week ended above or below where it started. */
export function trendOf(points: readonly number[]): Trend {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || first === last) return "neutral";
  return last > first ? "up" : "down";
}
