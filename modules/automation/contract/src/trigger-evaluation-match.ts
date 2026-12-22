/**
 * The evaluation-event half of a trigger's match plan: one evaluation result as the event carries
 * it, and whether it passes the plan's evaluation-row conditions. Spec: trigger-query.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  type TriggerEvaluationRowColumn,
  type TriggerEvaluationRowCondition,
  type TriggerMatchPlan,
  type TriggerRowOperator,
} from "./trigger-match-plan.ts";

/** One evaluation result as the evaluation event carries it, for the evaluation-row check. */
const triggerEvaluationRowSchemaDefinition = z.object({
  evaluatorId: z.string().nullable(),
  evaluatorName: z.string().nullable(),
  evaluatorType: z.string().nullable(),
  evaluatorVersion: z.number().nullable(),
  status: z.string().nullable(),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
  reason: z.string().nullable(),
  origin: z.string().nullable(),
  isGuardrail: z.boolean().nullable(),
  costUsd: z.number().nullable(),
  conversationId: z.string().nullable(),
});
export interface TriggerEvaluationRowSchema extends Named<
  typeof triggerEvaluationRowSchemaDefinition
> {}
export const triggerEvaluationRowSchema: TriggerEvaluationRowSchema =
  triggerEvaluationRowSchemaDefinition;
export type TriggerEvaluationRow = z.infer<typeof triggerEvaluationRowSchema>;

const ROW_VALUES: Readonly<
  Record<
    TriggerEvaluationRowColumn,
    (row: TriggerEvaluationRow) => string | number | boolean | null
  >
> = {
  EvaluatorId: (row) => row.evaluatorId,
  EvaluatorName: (row) => row.evaluatorName,
  EvaluatorType: (row) => row.evaluatorType,
  EvaluatorVersion: (row) => row.evaluatorVersion,
  Status: (row) => row.status,
  Passed: (row) => row.passed,
  Score: (row) => row.score,
  Label: (row) => row.label,
  Reason: (row) => row.reason,
  Origin: (row) => row.origin,
  IsGuardrail: (row) => row.isGuardrail,
  CostUsd: (row) => row.costUsd,
  ConversationId: (row) => row.conversationId,
};

/** Booleans compare as ClickHouse stores them, 1 and 0. */
function comparable(value: string | number | boolean): string | number {
  if (typeof value !== "boolean") return value;
  return value ? 1 : 0;
}

function compare(
  operator: TriggerRowOperator,
  actual: string | number,
  expected: string | number,
): boolean {
  switch (operator) {
    case "equals":
      return actual === expected;
    case "notEquals":
      return actual !== expected;
    case "less":
      return actual < expected;
    case "greater":
      return actual > expected;
    case "lessOrEquals":
      return actual <= expected;
    case "greaterOrEquals":
      return actual >= expected;
    default:
      return false;
  }
}

/** A missing value holds no comparison, NOT included, as in SQL. */
function holds(condition: TriggerEvaluationRowCondition, row: TriggerEvaluationRow): boolean {
  const value = ROW_VALUES[condition.column](row);
  if (value === null) return false;
  const actual = comparable(value);
  const members = [condition.value]
    .flat()
    .flatMap((member) => (member === null ? [] : [comparable(member)]));
  if (condition.operator === "in") return members.includes(actual);
  if (condition.operator === "notIn") return !members.includes(actual);
  const [expected] = members;
  if (expected === undefined || typeof expected !== typeof actual) return false;
  return compare(condition.operator, actual, expected);
}

/** Whether an evaluation result passes a plan's evaluation-event conditions, the guard included. */
export function matchesTriggerEvaluationRow(input: {
  plan: TriggerMatchPlan;
  row: TriggerEvaluationRow;
}): boolean {
  const { plan, row } = input;
  if (plan.subject !== "evaluations") return false;
  if (row.origin !== "online" && row.isGuardrail !== true) return false;
  return plan.evaluationRow.every((condition) => holds(condition, row));
}
