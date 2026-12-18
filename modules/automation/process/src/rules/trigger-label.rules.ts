import {
  labelActionParamsSchema,
  matchesTriggerEvaluationRow,
  type TriggerEvaluationRow,
  type TriggerSummary,
} from "@langwatch/automation-contract";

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

const EVALUATION_IDENTITY_COLUMNS: ReadonlySet<string> = new Set([
  "EvaluatorId",
  "EvaluatorName",
  "EvaluatorType",
]);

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
  const identity = path.plan.evaluationRow.filter(({ column }) =>
    EVALUATION_IDENTITY_COLUMNS.has(column),
  );
  const sameEvaluation =
    identity.length > 0
      ? matchesTriggerEvaluationRow({ plan: { ...path.plan, evaluationRow: identity }, row })
      : (trigger.monitorId ?? null) !== null && row.evaluatorId === trigger.monitorId;

  return sameEvaluation ? params.data.label : undefined;
}
