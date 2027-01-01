/**
 * When a test over an API key needs a spending limit, what one of its calls cost, and how a row
 * the limit left out reads. Pure.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
import type { OnlineEvaluationPaidTest } from "@langwatch/evaluation-contract";
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { TopicWindowClusteringResult } from "@langwatch/topic-contract";

import { paysJudge } from "./evaluation-backfill-price.rules.ts";
import { billedCostOf } from "./evaluation-execution-result.rules.ts";
import { checkCallsNoModel } from "./online-evaluation-budget.rules.ts";

/**
 * What one call cost: an amount in USD, nothing because no judge ran, an answer with no readable
 * cost, or a failure that does not say what it cost.
 */
export type TestCallCost =
  | Readonly<{ kind: "known"; usd: number }>
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "unknown" }>
  | Readonly<{ kind: "failed" }>;

/** The answer of a row whose call the spending limit had no room for. */
export const SPENDING_LIMIT_REACHED: SingleEvaluationResult = {
  status: "skipped",
  details: "Not judged: the calls made so far use up the spending limit of this request.",
};

/** The answer of a row not started when the caller closed the request. */
export const REQUEST_CLOSED: SingleEvaluationResult = {
  status: "skipped",
  details: "Not judged: the request was closed before this row's turn.",
};

/**
 * Whether judging with this evaluator can cost money. A workflow and custom code always can, as
 * they may call a model of their own; a rule-based check and a column of the query never do.
 */
export function testCanCostMoney({
  evaluatorType,
  engine,
}: {
  evaluatorType: string;
  engine: EvaluatorEngine | null;
}): boolean {
  if (!testCostIsReadable({ evaluatorType, engine })) return true;
  return !checkCallsNoModel(evaluatorType) && paysJudge(engine);
}

/**
 * Whether a judge of this kind answers what a call cost; a workflow and custom code spend on
 * their own. The model it runs on can still have no price: `isCallCostKnown` of the estimate.
 */
export function testCostIsReadable({
  evaluatorType,
  engine,
}: {
  evaluatorType: string;
  engine: EvaluatorEngine | null;
}): boolean {
  if (evaluatorType.startsWith("custom/") || evaluatorType.startsWith("code/")) return false;
  return engine?.kind !== "code";
}

/** What the card a person says yes to tells of a run's cost: how much it judges, and its limit. */
export function testCostSentence({
  most,
  limitUsd,
  isCostReadable,
  groupsTopics,
}: Pick<
  OnlineEvaluationPaidTest,
  "most" | "limitUsd" | "isCostReadable" | "groupsTopics"
>): string {
  if (groupsTopics) {
    return `It groups the texts of at most ${most} into topics in one go, with no estimate first, so the limit of USD ${limitUsd} cannot stop it.`;
  }
  return isCostReadable
    ? `It judges at most ${most} and stops at USD ${limitUsd}.`
    : `It judges at most ${most}. LangWatch cannot read its cost, so the limit of USD ${limitUsd} cannot stop it.`;
}

/**
 * What a judge call cost, read from any status: a paid call can still fail. A row skipped without
 * a cost asked no judge; no cost is below 0.
 */
export function judgeCallCostOf(result: SingleEvaluationResult): TestCallCost {
  const billed = billedCostOf(result);
  if (billed.kind === "billed") {
    const { amount, currency } = billed.cost;
    if (currency.toUpperCase() === "USD" && isAmount(amount)) return { kind: "known", usd: amount };
  }
  if (result.status === "error") return { kind: "failed" };
  const isAnswered = result.status === "processed" || ("cost" in result && Boolean(result.cost));
  return { kind: isAnswered ? "unknown" : "none" };
}

/**
 * The result of a judge whose cost LangWatch cannot read, without the 0 it answers in its place:
 * the provider bills that call to the organization.
 */
export function withoutUnreadCost(result: SingleEvaluationResult): SingleEvaluationResult {
  const billed = billedCostOf(result);
  if (billed.kind === "unbilled" || billed.cost.amount !== 0) return result;
  return { ...result, cost: undefined } as SingleEvaluationResult;
}

/** What one grouping of a window's texts into topics cost. */
export function topicCallCostOf({ costUsd }: TopicWindowClusteringResult): TestCallCost {
  return costUsd === null || !isAmount(costUsd)
    ? { kind: "unknown" }
    : { kind: "known", usd: costUsd };
}

function isAmount(usd: number): boolean {
  return Number.isFinite(usd) && usd >= 0;
}
