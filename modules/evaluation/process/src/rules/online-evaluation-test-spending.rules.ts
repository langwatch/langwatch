/**
 * When a test over an API key needs a spending limit, what one of its calls cost, and how a row
 * the limit left out reads. Pure.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
import type { OnlineEvaluationPaidTest } from "@langwatch/evaluation-contract";
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { TopicWindowClusteringResult } from "@langwatch/topic-contract";

import { paysJudge } from "./evaluation-backfill-price.rules.ts";
import { checkCallsNoModel } from "./online-evaluation-budget.rules.ts";

/** What one call cost: an amount in USD, nothing because no judge ran, or no readable cost. */
export type TestCallCost =
  | Readonly<{ kind: "known"; usd: number }>
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "unknown" }>;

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

/** Whether LangWatch reads what a call cost; a workflow and custom code spend on their own. */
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
}: Pick<OnlineEvaluationPaidTest, "most" | "limitUsd" | "isCostReadable">): string {
  return isCostReadable
    ? `It judges at most ${most} and stops at USD ${limitUsd}.`
    : `It judges at most ${most}. LangWatch cannot read its cost, so the limit of USD ${limitUsd} cannot stop it.`;
}

/** What a judge call cost. A row skipped without a cost asked no judge; no cost is below 0. */
export function judgeCallCostOf(result: SingleEvaluationResult): TestCallCost {
  if (result.status === "error") return { kind: "unknown" };
  const { cost } = result;
  if (cost && cost.currency.toUpperCase() === "USD" && isAmount(cost.amount)) {
    return { kind: "known", usd: cost.amount };
  }
  return result.status === "skipped" && !cost ? { kind: "none" } : { kind: "unknown" };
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
