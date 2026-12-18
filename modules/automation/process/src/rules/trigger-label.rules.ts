import {
  AutomationLabelQueryRequiredError,
  labelActionParamsSchema,
  matchesTriggerEvaluationRow,
  triggerPlanEvaluatorIds,
  type TriggerAction,
  type TriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";

import { triggerMatchPathFor } from "./trigger-match-path.rules.ts";

type LabelTrigger = Pick<
  TriggerSummary,
  | "id"
  | "action"
  | "actionParams"
  | "query"
  | "matchPlan"
  | "filterQuery"
  | "filters"
  | "queryMigration"
  | "monitorId"
>;

/**
 * The one evaluation whose pass takes a label off, empty when none: the plan's single
 * `EvaluatorId = '<id>'`, else the linked monitor. A type or a name can match many evaluations.
 */
export function findLabelRemovalEvaluatorIds({
  plan,
  monitorId,
}: {
  plan: TriggerMatchPlan;
  monitorId: string | null | undefined;
}): string[] {
  const ids = [...new Set(triggerPlanEvaluatorIds(plan))];
  if (ids.length > 0) return ids.length === 1 ? ids : [];
  return monitorId ? [monitorId] : [];
}

/** Whether the label params leave removal on, as the provider reads them (on by default). */
function removesOnPass(actionParams: unknown): boolean {
  const params = labelActionParamsSchema.safeParse(actionParams);
  return params.success && params.data.removeOnPass;
}

/** A label taken off on a pass names the one evaluation that does it, or turns removal off. */
export function assertLabelRemovalNamesEvaluation(input: {
  action: TriggerAction;
  actionParams: unknown;
  matchPlan: TriggerMatchPlan | null | undefined;
  monitorId: string | null | undefined;
}): void {
  const { matchPlan } = input;
  if (input.action !== "ADD_LABEL" || !matchPlan || matchPlan.subject !== "evaluations") return;
  if (!removesOnPass(input.actionParams)) return;
  const ids = findLabelRemovalEvaluatorIds({ plan: matchPlan, monitorId: input.monitorId });
  if (ids.length > 0) return;
  throw new AutomationLabelQueryRequiredError({ reason: "no_evaluator" });
}

/** The label a trigger takes off on a passing result, or none when it keeps its label. */
export function deriveLabelRemovedOnPass(input: {
  trigger: LabelTrigger;
  queryFlagOn: boolean;
  row: TriggerEvaluationRow | undefined;
}): string | undefined {
  const { trigger, row } = input;
  if (trigger.action !== "ADD_LABEL" || row === undefined) return undefined;
  if (row.status !== "processed" || row.passed !== true) return undefined;
  const params = labelActionParamsSchema.safeParse(trigger.actionParams);
  if (!params.success || !params.data.removeOnPass) return undefined;
  const path = triggerMatchPathFor({ trigger, queryFlagOn: input.queryFlagOn });
  if (path.kind !== "plan" && path.kind !== "microbatch") return undefined;
  if (path.plan.subject !== "evaluations") return undefined;
  const [evaluatorId] = findLabelRemovalEvaluatorIds({
    plan: path.plan,
    monitorId: trigger.monitorId,
  });
  if (evaluatorId === undefined) return undefined;
  const identity = [
    { column: "EvaluatorId" as const, operator: "equals" as const, value: evaluatorId },
  ];
  const sameEvaluation = matchesTriggerEvaluationRow({
    plan: { ...path.plan, evaluationRow: identity },
    row,
  });
  return sameEvaluation ? params.data.label : undefined;
}

/**
 * Whether the latest result of the evaluation whose pass takes the label off has passed, so a
 * delayed or retried add from an earlier failure must not put the label back.
 */
export function isLabelSupersededByPass(input: {
  trigger: Pick<TriggerSummary, "actionParams" | "matchPlan" | "monitorId">;
  runs: readonly Pick<EvaluationRunData, "evaluatorId" | "status" | "passed" | "createdAt">[];
}): boolean {
  const plan = input.trigger.matchPlan;
  if (!plan || plan.subject !== "evaluations") return false;
  if (!removesOnPass(input.trigger.actionParams)) return false;
  const [evaluatorId] = findLabelRemovalEvaluatorIds({
    plan,
    monitorId: input.trigger.monitorId,
  });
  if (evaluatorId === undefined) return false;
  const latest = input.runs
    .filter((run) => run.evaluatorId === evaluatorId && run.status === "processed")
    .reduce<(typeof input.runs)[number] | undefined>(
      (last, run) => (last === undefined || run.createdAt > last.createdAt ? run : last),
      undefined,
    );
  return latest?.passed === true;
}
