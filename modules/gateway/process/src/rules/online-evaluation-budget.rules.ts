/**
 * What stops an online evaluation, from one reading of the budget ledger. Pure. ADR-275.
 * Spec: modules/gateway/specs/online-evaluation-budget-check.feature
 */
import {
  computeBudgetPeriodFloorMs,
  currentPeriodStart,
  type GatewayBudgetResource,
  ONLINE_EVALUATION_SCOPE,
  type OnlineEvaluationBudgetStop,
  onlineEvaluationBudgetId,
} from "@langwatch/gateway-contract";
import type { Instant } from "@langwatch/time";

import type { BudgetSpendTarget, ScopeSpend } from "../repositories/gateway-budget-spend.repository.ts";
import { computePeriodEndsAtMs } from "./gateway-budget-crossing.rules.ts";

const NANO_PER_USD = 1_000_000_000;
const DAY_MS = 86_400_000;

/** One budget's spend at a reading, and when its period ends (null when it never does). */
type BudgetReading = Readonly<{
  budget: Exclude<OnlineEvaluationBudgetStop["budget"], { kind: "daily_cap" }>;
  limitUsd: number;
  spentNanoUsd: number;
  endsAt: number | null;
}>;

/** What the ledger said about one online evaluation, and when. */
export type OnlineEvaluationBudgetReading = Readonly<{
  readAt: number;
  day: Readonly<{ spentNanoUsd: number; endsAt: number }>;
  budgets: readonly BudgetReading[];
}>;

/** The ledger bucket of one online evaluation's UTC day. */
export function onlineEvaluationDayTarget(onlineEvaluationId: string): BudgetSpendTarget {
  return {
    budgetId: onlineEvaluationBudgetId(onlineEvaluationId),
    scope: ONLINE_EVALUATION_SCOPE,
    scopeId: onlineEvaluationId,
    window: "DAY",
    match: "exact",
  };
}

/** A budget's bucket as the pre-request check reads it. */
export function budgetSpendTargetOf({
  budget,
  bucketScopeId,
  now,
}: {
  budget: GatewayBudgetResource;
  bucketScopeId: string;
  now: Instant;
}): BudgetSpendTarget {
  return {
    budgetId: budget.id,
    scope: budget.scopeType,
    scopeId: bucketScopeId,
    window: budget.window,
    match: "exact",
    periodFloorMs: computeBudgetPeriodFloorMs(budget, now),
  };
}

export function onlineEvaluationReadingOf({
  onlineEvaluationId,
  budgets,
  spends,
  now,
}: {
  onlineEvaluationId: string;
  budgets: readonly GatewayBudgetResource[];
  spends: readonly ScopeSpend[];
  now: Instant;
}): OnlineEvaluationBudgetReading {
  const spentByBudget = new Map(spends.map((spend) => [spend.budgetId, spend.spentNanoUsd]));
  return {
    readAt: now.epochMilliseconds,
    day: {
      spentNanoUsd: spentByBudget.get(onlineEvaluationBudgetId(onlineEvaluationId)) ?? 0,
      endsAt: currentPeriodStart("DAY", now).epochMilliseconds + DAY_MS,
    },
    budgets: budgets.map((budget) => ({
      budget: { kind: "budget", id: budget.id, name: budget.name, scope: budget.scopeType },
      limitUsd: Number(budget.limitUsd.toString()),
      spentNanoUsd: spentByBudget.get(budget.id) ?? 0,
      endsAt: computePeriodEndsAtMs({ budget, now }),
    })),
  };
}

/** The spent budgets of a reading; a period that has ended since counts as nothing spent. */
function spentBudgetsOf({
  reading,
  dailyCapUsd,
  now,
}: {
  reading: OnlineEvaluationBudgetReading;
  dailyCapUsd: number | null;
  now: number;
}): readonly OnlineEvaluationBudgetStop[] {
  const day =
    dailyCapUsd === null
      ? []
      : [{ budget: { kind: "daily_cap" } as const, limitUsd: dailyCapUsd, ...reading.day }];
  return [...day, ...reading.budgets]
    .filter(({ endsAt }) => endsAt === null || endsAt > now)
    .filter(({ limitUsd, spentNanoUsd }) => spentNanoUsd >= Math.round(limitUsd * NANO_PER_USD))
    .map(({ budget, limitUsd, spentNanoUsd, endsAt }) => ({
      budget,
      limitUsd,
      spentUsd: spentNanoUsd / NANO_PER_USD,
      resumesAt: endsAt,
    }));
}

/** The budget that keeps the evaluation stopped longest, or none when each has room. */
export function onlineEvaluationStopsOf(input: {
  reading: OnlineEvaluationBudgetReading;
  dailyCapUsd: number | null;
  now: number;
}): readonly OnlineEvaluationBudgetStop[] {
  const until = ({ resumesAt }: OnlineEvaluationBudgetStop) => resumesAt ?? Infinity;
  return spentBudgetsOf(input).toSorted((left, right) => {
    const [leftUntil, rightUntil] = [until(left), until(right)];
    return leftUntil === rightUntil ? 0 : rightUntil - leftUntil;
  });
}
