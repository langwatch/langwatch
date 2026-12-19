import {
  hasActionableTriggerFilters,
  triggerQueryIsCurrent,
  type TriggerSummary,
} from "@langwatch/automation-contract";

import type { TriggerMatchPlan } from "./trigger-match-plan.ts";

/**
 * How one trigger is matched: by its query's plan in memory or on the micro-batch, by its old
 * `filterQuery` or `filters`, or not at all. A trigger with only a query matches nothing while the
 * flag is off, rather than reading its empty `filters` as "every trace" (trigger-query.feature).
 */
export type TriggerMatchPath =
  | Readonly<{ kind: "plan"; plan: TriggerMatchPlan }>
  | Readonly<{ kind: "microbatch"; plan: TriggerMatchPlan }>
  | Readonly<{ kind: "legacy" }>
  | Readonly<{ kind: "skip" }>;

type MatchedTrigger = Pick<
  TriggerSummary,
  "query" | "matchPlan" | "filterQuery" | "filters" | "queryMigration"
>;

/** Whether any of a project's triggers holds a query, so the flag is worth reading at all. */
export function anyTriggerHasQuery(triggers: readonly MatchedTrigger[]): boolean {
  return triggers.some((trigger) => (trigger.query ?? null) !== null);
}

/** Only an in-memory rows plan runs here; value and micro-batch plans have their own runtimes. */
function runsInMemory(plan: TriggerMatchPlan): boolean {
  return plan.shape === "rows" && !plan.needsClickHouse;
}

/** A rows plan with a condition only ClickHouse can check: queued, then matched each minute. */
export function runsOnTriggerMicrobatch(plan: TriggerMatchPlan): boolean {
  return plan.shape === "rows" && plan.needsClickHouse;
}

export function triggerMatchPathFor(input: {
  trigger: MatchedTrigger;
  queryFlagOn: boolean;
}): TriggerMatchPath {
  const { trigger, queryFlagOn } = input;
  if ((trigger.query ?? null) === null) return { kind: "legacy" };
  // A migrated statement whose old condition was edited since no longer speaks for it (ADR-258).
  if (!triggerQueryIsCurrent(trigger)) return { kind: "legacy" };
  const plan = trigger.matchPlan ?? null;
  if (queryFlagOn && plan !== null && runsInMemory(plan)) return { kind: "plan", plan };
  if (queryFlagOn && plan !== null && runsOnTriggerMicrobatch(plan)) {
    return { kind: "microbatch", plan };
  }
  const hasOldCondition =
    (trigger.filterQuery ?? "").trim() !== "" || hasActionableTriggerFilters(trigger.filters);
  return hasOldCondition ? { kind: "legacy" } : { kind: "skip" };
}
