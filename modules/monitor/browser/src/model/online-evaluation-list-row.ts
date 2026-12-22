/**
 * How one row of the online evaluations list reads beyond the shared result words: a topic
 * clustering evaluation's topics, the label strip, the judged count and the model's name.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import type { OnlineEvaluationResultTotals } from "@langwatch/evaluation-contract";
import {
  decisionModelPickerTitle,
  findDecisionModel,
  modelDisplayLabel,
} from "@langwatch/model-provider-contract";

import { formatCount, formatPercent, type WeekResult } from "./online-evaluation-results-words.ts";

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

/** A model's name as a person reads it: LangWatch's own by product name, others bare. */
export function modelNameOf(modelId: string): string {
  const decision = findDecisionModel(modelId);
  if (decision) return decisionModelPickerTitle(decision);
  return modelDisplayLabel({ fullModelId: modelId }) || modelId;
}
