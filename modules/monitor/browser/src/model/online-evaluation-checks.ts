/**
 * How the Review tab's automatic checks read: the thumbs down the judge failed too, and how often a
 * stronger model gave the same answer.
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import type { EvaluationChecks, EvaluationRejudge } from "@langwatch/evaluation-contract";
import { Temporal } from "@langwatch/time";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** The words of a card's line, and the smaller ones under it. */
export type CheckWords = Readonly<{ headline: string; detail: string }>;

/** An evaluation that is off, or was never checked, has no thumbs to show. */
export function hasThumbsCheck({ isChecked, thumbs }: EvaluationChecks): boolean {
  return isChecked || thumbs !== null;
}

/** Judging again that is still switched on shows also then, so it can be stopped. */
export function hasChecks(checks: EvaluationChecks): boolean {
  return hasThumbsCheck(checks) || checks.rejudge?.isOn === true;
}

function dayWordsOf(day: string): string {
  return Temporal.PlainDate.from(day).toLocaleString("en-GB", { day: "numeric", month: "short" });
}

export function thumbsWordsOf(thumbs: EvaluationChecks["thumbs"]): CheckWords {
  if (!thumbs) {
    return {
      headline: "Compared with your users' thumbs down once a day",
      detail: "The first check runs within a day.",
    };
  }
  const { compared, agreed, day } = thumbs;
  return {
    headline:
      compared === 0
        ? "No thumbs down on a result that passed or failed"
        : `${agreed} of ${compared} thumbs down also failed here`,
    detail: `Last 30 days. Last checked ${dayWordsOf(day)}.`,
  };
}

const STOPPED_WORDS = {
  budget: "The last check stopped at the daily cap or a budget.",
  errors: "The last check stopped because the model did not answer.",
  no_model: "The last check found no stronger model.",
  no_results: "The last check had no new results to judge.",
} as const;

/** What judging again found so far; empty while it is off and found nothing. */
export function agreementWithModelOf({
  isOn,
  compared,
  agreed,
  lastDay,
  stoppedBy,
}: EvaluationRejudge): string {
  const stopped = isOn && stoppedBy ? STOPPED_WORDS[stoppedBy] : "";
  if (compared > 0) {
    return [`Same answer on ${agreed} of ${compared} in the last 7 days.`, stopped]
      .filter(Boolean)
      .join(" ");
  }
  if (!isOn) return "";
  return lastDay ? stopped || "No answers to compare yet." : "The first check runs within a day.";
}

/** What it does and what it costs, in view before it is switched on. */
export function rejudgeWordsOf({
  isOn,
  isOffered,
  model,
  resultsPerDay,
  costPerDayUsd,
}: EvaluationRejudge): string {
  if (!isOffered) return "It judges nothing while this evaluation is off or cannot be compared.";
  if (!model) {
    return "Set a default Judge model stronger than this judge's own to have results judged again.";
  }
  const does = `${model} judges up to ${resultsPerDay} of yesterday's results again each day.`;
  if (costPerDayUsd !== null) {
    return `${does} About ${costWordsOf(costPerDayUsd)} a day, within this evaluation's daily cap.`;
  }
  return isOn ? does : `${does} Someone who can see costs has to switch it on.`;
}

function costWordsOf(cost: number): string {
  return cost < 0.01 ? "$0.01" : USD.format(cost);
}

/** On only with its cost in view; off always. */
export function canSwitchRejudge({ isOn, model, costPerDayUsd }: EvaluationRejudge): boolean {
  return isOn || (model !== null && costPerDayUsd !== null);
}
