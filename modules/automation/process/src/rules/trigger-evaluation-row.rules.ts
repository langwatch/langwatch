import type { TriggerEvaluationRow } from "@langwatch/automation-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";

/** The result fields an evaluation event carries; a completed event leaves the evaluator out. */
export type EvaluationSettledResult = Readonly<{
  evaluatorId?: string | null;
  evaluatorName?: string | null;
  evaluatorType?: string | null;
  evaluatorVersion?: number | null;
  isGuardrail?: boolean | null;
  passed?: boolean | null;
  score?: number | null;
  label?: string | null;
  reason?: string | null;
  origin?: string | null;
  costUsd?: number | null;
  conversationId?: string | null;
}>;

type StoredRun = Pick<
  EvaluationRunData,
  "evaluatorId" | "evaluatorName" | "evaluatorType" | "isGuardrail" | "status"
> &
  Partial<
    Pick<
      EvaluationRunData,
      | "evaluatorVersion"
      | "passed"
      | "score"
      | "label"
      | "reason"
      | "origin"
      | "costUsd"
      | "conversationId"
    >
  >;

/** The row an evaluations plan checks: the event's own fields first, the stored run's after. */
export function triggerEvaluationRowOf(input: {
  status: string;
  result: EvaluationSettledResult;
  run: StoredRun | null;
}): TriggerEvaluationRow {
  const { status, result, run } = input;
  return {
    evaluatorId: result.evaluatorId ?? run?.evaluatorId ?? null,
    evaluatorName: result.evaluatorName ?? run?.evaluatorName ?? null,
    evaluatorType: result.evaluatorType ?? run?.evaluatorType ?? null,
    evaluatorVersion: result.evaluatorVersion ?? run?.evaluatorVersion ?? null,
    status,
    passed: result.passed ?? run?.passed ?? null,
    score: result.score ?? run?.score ?? null,
    label: result.label ?? run?.label ?? null,
    reason: result.reason ?? run?.reason ?? null,
    origin: result.origin ?? run?.origin ?? null,
    isGuardrail: result.isGuardrail ?? run?.isGuardrail ?? null,
    costUsd: result.costUsd ?? run?.costUsd ?? null,
    conversationId: result.conversationId ?? run?.conversationId ?? null,
  };
}

/** A stored run read back as the row it was when its event arrived. */
export function triggerEvaluationRowOfRun(run: StoredRun): TriggerEvaluationRow {
  return triggerEvaluationRowOf({ status: run.status, result: {}, run });
}
