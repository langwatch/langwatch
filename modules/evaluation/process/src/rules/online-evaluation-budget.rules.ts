/**
 * An online evaluation on the gateway's budgets: how its spend rows name it, the model its budgets
 * are asked for, and how a stopped run reads. Pure. ADR-275.
 * Spec: modules/evaluation/specs/online-evaluation-budgets.feature
 */
import {
  EVALUATION_BUDGET_SKIP_REASON,
  EVALUATION_DAILY_CAP_SKIP_REASON,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { type EvaluatorEngine, RULE_BASED_EVALUATOR_TYPES } from "@langwatch/evaluator-contract";
import type {
  OnlineEvaluationBudgetStop,
  OnlineEvaluationSpendReference,
} from "@langwatch/gateway-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

import { isQueryEngine } from "./evaluation-deterministic.rules.ts";

const DAY_MS = 86_400_000;

/** The UTC day an instant falls on: its end and its YYYY-MM-DD name. */
export type SpendDay = Readonly<{ day: string; endsAt: number }>;

export function spendDayOf(nowMs: number): SpendDay {
  const startsAt = Math.floor(nowMs / DAY_MS) * DAY_MS;
  return { day: utcDayOf(startsAt), endsAt: startsAt + DAY_MS };
}

function utcDayOf(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toString().slice(0, 10);
}

function utcMinuteOf(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toString().slice(0, 16).replace("T", " ");
}

/** What a judge call's spend row says it was made for; a backfill's leaves the day's cap alone. */
export function onlineEvaluationSpendReferenceOf({
  monitor,
  data,
}: {
  monitor: Pick<MonitorWithEvaluator, "id" | "name">;
  data: Pick<ExecuteEvaluationCommandData, "evaluatorName" | "backfill">;
}): OnlineEvaluationSpendReference {
  return {
    id: monitor.id,
    name: monitor.name || data.evaluatorName || monitor.id,
    ...(data.backfill ? { backfillId: data.backfill.id } : {}),
  };
}

/** Whether a built-in check calls no model: it costs nothing, so no cap or budget stops it. */
export function checkCallsNoModel(evaluatorType: string): boolean {
  return RULE_BASED_EVALUATOR_TYPES.has(evaluatorType);
}

/** Whether a run is answered by its query or by a fixed rule, which no limit can stop. */
export function runCallsNoModel({
  engine,
  evaluatorType,
}: {
  engine?: EvaluatorEngine | null | undefined;
  evaluatorType: string;
}): boolean {
  return isQueryEngine(engine) || checkCallsNoModel(evaluatorType);
}

/** The provider-prefixed model the evaluator's settings name; none when they leave it out. */
export function judgeModelOf(settings: Record<string, unknown> | null | undefined): {
  model?: string;
} {
  const model = settings?.model ?? settings?.embeddings_model;
  return typeof model === "string" && model.includes("/") ? { model } : {};
}

/** When a stop ends by itself, for comparing stops: one that never does lasts longest. */
export function stopEndOf({ resumesAt }: Pick<OnlineEvaluationBudgetStop, "resumesAt">): number {
  return resumesAt ?? Number.MAX_SAFE_INTEGER;
}

/** Why a stopped run was not judged, as the skipped run records it. */
export function budgetStopSkipOf(stop: OnlineEvaluationBudgetStop): {
  reason: string;
  details: string;
} {
  if (stop.budget.kind === "daily_cap") {
    return {
      reason: EVALUATION_DAILY_CAP_SKIP_REASON,
      details:
        "Skipped: this online evaluation reached its daily cap. It evaluates again from 00:00 UTC, or sooner if the cap is raised.",
    };
  }
  const resumes =
    stop.resumesAt === null
      ? "It evaluates again once the budget is raised or reset."
      : `It evaluates again when the budget resets on ${utcMinuteOf(stop.resumesAt)} UTC, or sooner if the budget is raised.`;
  return {
    reason: EVALUATION_BUDGET_SKIP_REASON,
    details: `Skipped: the budget "${stop.budget.name}" is spent. ${resumes}`,
  };
}
