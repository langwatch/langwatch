/**
 * An online evaluation's place on the budget ledger: the UTC-day bucket its spend lands in, and
 * the check it asks before a judge call. No budget row backs the bucket: the limit is the
 * evaluation's own daily cap. ADR-275. Spec: gateway/specs/online-evaluation-budget-check.feature
 */
import type { GatewayBudgetScopeType } from "./gateway.budget.ts";

/**
 * Deliberately not a `GatewayBudgetScopeType`: no budget can be created under it, and the previous
 * release's database client would refuse a new enum value.
 */
export const ONLINE_EVALUATION_SCOPE = "ONLINE_EVALUATION" as const;

/** What a ledger row can be charged to: a budget's scope, or an online evaluation's own day. */
export type GatewayLedgerScope = GatewayBudgetScopeType | typeof ONLINE_EVALUATION_SCOPE;

/**
 * The online evaluation a judge call was made for, as its spend row names it. A call made by a
 * backfill names it too: budgets are charged, the evaluation's daily bucket is not.
 */
export type OnlineEvaluationSpendReference = Readonly<{
  id: string;
  name: string;
  backfillId?: string | undefined;
}>;

/** The label every spend row of an online evaluation carries, which usage filters on. */
export const ONLINE_EVALUATION_SPEND_LABEL = "online_evaluation";

/** The ledger's budget id for one online evaluation's daily bucket; never a real budget's id. */
export function onlineEvaluationBudgetId(onlineEvaluationId: string): string {
  return `online_evaluation:${onlineEvaluationId}`;
}

export type OnlineEvaluationBudgetCheckInput = Readonly<{
  projectId: string;
  onlineEvaluationId: string;
  /** The evaluation's own limit per UTC day; null when it has none. */
  dailyCapUsd: number | null;
  /** The provider-prefixed model the judge calls, which budgets limited to one provider read. */
  model?: string | undefined;
  /** Reads the ledger now; when it cannot be read the answer is `unreadable`, not the last one. */
  isFresh?: boolean | undefined;
}>;

/** What stops an online evaluation: its own daily cap, or a blocking budget that is spent. */
export type OnlineEvaluationBudgetStop = Readonly<{
  budget:
    | Readonly<{ kind: "daily_cap" }>
    | Readonly<{ kind: "budget"; id: string; name: string; scope: GatewayBudgetScopeType }>;
  limitUsd: number;
  spentUsd: number;
  /** Epoch milliseconds the budget's period ends; null for a budget that never resets by itself. */
  resumesAt: number | null;
}>;

/** Where the evaluation stands. `unreadable` when the ledger never answered: the run goes ahead. */
export type OnlineEvaluationBudgetCheck =
  | Readonly<{ decision: "allow" }>
  | Readonly<{ decision: "unreadable" }>
  | Readonly<{
      decision: "stop";
      stop: OnlineEvaluationBudgetStop;
      /** Set when a limit could not be read, which may stop the evaluation for longer. */
      isPartial?: true;
    }>;
