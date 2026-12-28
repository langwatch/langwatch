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

import { triggerEvaluationRowOfRun } from "./trigger-evaluation-row.rules.ts";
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
  if (ids.length === 0) throw new AutomationLabelQueryRequiredError({ reason: "no_evaluator" });
  if (hasConditionOffTheResult(matchPlan)) {
    throw new AutomationLabelQueryRequiredError({ reason: "unchecked_condition" });
  }
}

/** Whether the author wrote a condition a single result cannot answer, so a pass cannot be read. */
function hasConditionOffTheResult(plan: TriggerMatchPlan): boolean {
  return plan.conditions.some(
    (condition) => !condition.added && condition.runsOn !== "window" && !condition.evaluationRow,
  );
}

/** Whether a row is an online or guardrail result of the one evaluation whose pass removes. */
function isOfRemovalEvaluation(input: {
  plan: TriggerMatchPlan;
  evaluatorId: string;
  row: TriggerEvaluationRow;
}): boolean {
  const identity = [
    { column: "EvaluatorId" as const, operator: "equals" as const, value: input.evaluatorId },
  ];
  return matchesTriggerEvaluationRow({
    plan: { ...input.plan, evaluationRow: identity },
    row: input.row,
  });
}

/**
 * A pass, or for a result that holds no pass or fail, a score that is not under a line the trigger
 * draws. Any other condition on the score, such as one above a line, says nothing of a pass.
 */
function isPassFor({ plan, row }: { plan: TriggerMatchPlan; row: TriggerEvaluationRow }): boolean {
  if (row.passed !== null) return row.passed;
  if (row.score === null) return false;
  return plan.evaluationRow.some(
    (condition) =>
      condition.column === "Score" &&
      (condition.operator === "less" || condition.operator === "lessOrEquals") &&
      !matchesTriggerEvaluationRow({ plan: { ...plan, evaluationRow: [condition] }, row }),
  );
}

/**
 * Whether a result takes the label off: a processed pass of the removal evaluation that the
 * trigger's own conditions do not match, so a trigger on passing results keeps its label.
 */
function isRemovingPass(input: {
  plan: TriggerMatchPlan;
  evaluatorId: string;
  row: TriggerEvaluationRow;
}): boolean {
  const { plan, row } = input;
  if (row.status !== "processed" || !isPassFor({ plan, row })) return false;
  return isOfRemovalEvaluation(input) && !matchesTriggerEvaluationRow({ plan, row });
}

/** The label a trigger takes off on a passing result, or none when it keeps its label. */
export function deriveLabelRemovedOnPass(input: {
  trigger: LabelTrigger;
  queryFlagOn: boolean;
  row: TriggerEvaluationRow | undefined;
}): string | undefined {
  const { trigger, row } = input;
  if (trigger.action !== "ADD_LABEL" || row === undefined) return undefined;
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
  return isRemovingPass({ plan: path.plan, evaluatorId, row }) ? params.data.label : undefined;
}

type LabelRun = Parameters<typeof triggerEvaluationRowOfRun>[0] &
  Pick<EvaluationRunData, "createdAt">;
type ReadRun = Readonly<{ run: LabelRun; row: TriggerEvaluationRow }>;

/**
 * Whether the latest result of the evaluation whose pass takes the label off is such a pass, so a
 * delayed or retried add from an earlier failure must not put the label back.
 */
export function isLabelSupersededByPass(input: {
  trigger: Pick<TriggerSummary, "actionParams" | "matchPlan" | "monitorId">;
  runs: readonly LabelRun[];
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
    .map((run): ReadRun => ({ run, row: triggerEvaluationRowOfRun(run) }))
    .filter(
      ({ row }) => row.status === "processed" && isOfRemovalEvaluation({ plan, evaluatorId, row }),
    )
    .reduce<ReadRun | undefined>(
      (last, next) => (last === undefined || next.run.createdAt > last.run.createdAt ? next : last),
      undefined,
    );
  return latest !== undefined && isRemovingPass({ plan, evaluatorId, row: latest.row });
}
