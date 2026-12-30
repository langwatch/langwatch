/**
 * What stops an online evaluation, from readings of the budget ledger. Pure. ADR-275.
 * Spec: modules/gateway/specs/online-evaluation-budget-check.feature
 */
import {
  computeBudgetPeriodFloorMs,
  currentPeriodStart,
  type GatewayBudgetResource,
  type GatewayResolvedBudget,
  ONLINE_EVALUATION_SCOPE,
  type OnlineEvaluationBudgetCheck,
  type OnlineEvaluationBudgetStop,
  onlineEvaluationBudgetId,
} from "@langwatch/gateway-contract";
import type { Instant } from "@langwatch/time";

import type {
  BudgetSpendTarget,
  ScopeSpend,
} from "../repositories/gateway-budget-spend.repository.ts";
import { computePeriodEndsAtMs } from "./gateway-budget-crossing.rules.ts";

const NANO_PER_USD = 1_000_000_000;
const DAY_MS = 86_400_000;

/** How old a ledger reading may be, as a virtual key's bundle allows. */
const READING_MAX_AGE_MS = 10_000;
/** How old it may be from half of a limit on, where the next calls may pass it. */
const NEAR_LIMIT_READING_MAX_AGE_MS = 1_000;
const NEAR_LIMIT_SHARE = 0.5;

/** One limit, what is spent against it, and when its period ends (null when it never does). */
export type BudgetStanding = Readonly<{
  budget: OnlineEvaluationBudgetStop["budget"];
  limitUsd: number;
  spentNanoUsd: number;
  endsAt: number | null;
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
  resolved: { budget, bucketScopeId },
  now,
}: {
  resolved: GatewayResolvedBudget;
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

export function dailyCapStandingOf({
  dailyCapUsd,
  spends,
  now,
}: {
  dailyCapUsd: number;
  spends: readonly ScopeSpend[];
  now: Instant;
}): BudgetStanding {
  return {
    budget: { kind: "daily_cap" },
    limitUsd: dailyCapUsd,
    spentNanoUsd: spends[0]?.spentNanoUsd ?? 0,
    endsAt: currentPeriodStart("DAY", now).epochMilliseconds + DAY_MS,
  };
}

export function budgetStandingOf({
  budget,
  spends,
  now,
}: {
  budget: GatewayBudgetResource;
  spends: readonly ScopeSpend[];
  now: Instant;
}): BudgetStanding {
  return {
    budget: { kind: "budget", id: budget.id, name: budget.name, scope: budget.scopeType },
    limitUsd: Number(budget.limitUsd.toString()),
    spentNanoUsd: spends.find(({ budgetId }) => budgetId === budget.id)?.spentNanoUsd ?? 0,
    endsAt: computePeriodEndsAtMs({ budget, now }),
  };
}

function limitNanoUsdOf({ limitUsd }: BudgetStanding): number {
  return Math.round(limitUsd * NANO_PER_USD);
}

/** One second from half of a limit up to it. Ten below, and ten once spent: nothing more runs. */
export function readingMaxAgeMsOf(standings: readonly BudgetStanding[]): number {
  const isNear = standings.some((standing) => {
    const limitNanoUsd = limitNanoUsdOf(standing);
    return (
      standing.spentNanoUsd >= limitNanoUsd * NEAR_LIMIT_SHARE &&
      standing.spentNanoUsd < limitNanoUsd
    );
  });
  return isNear ? NEAR_LIMIT_READING_MAX_AGE_MS : READING_MAX_AGE_MS;
}

/** Stopped by the spent budget that lasts longest; allowed while every one has room. */
export function onlineEvaluationDecisionOf({
  standings,
  now,
}: {
  standings: readonly BudgetStanding[];
  now: number;
}): Exclude<OnlineEvaluationBudgetCheck, { decision: "unreadable" }> {
  const until = ({ endsAt }: BudgetStanding) => endsAt ?? Number.MAX_SAFE_INTEGER;
  const [spent] = standings
    // A period that ended since the reading counts as nothing spent.
    .filter((standing) => until(standing) > now)
    .filter((standing) => standing.spentNanoUsd >= limitNanoUsdOf(standing))
    .toSorted((left, right) => until(right) - until(left));
  if (!spent) return { decision: "allow" };
  return {
    decision: "stop",
    stop: {
      budget: spent.budget,
      limitUsd: spent.limitUsd,
      spentUsd: spent.spentNanoUsd / NANO_PER_USD,
      resumesAt: spent.endsAt,
    },
  };
}
