/**
 * What a new guardrail may choose, where the upgrade still has to move a check (ADR-285, ADR-286).
 */
import {
  type Evaluator,
  evaluatorConfigSchema,
  type EvaluatorJudgeEngine,
  isRetiredEvaluatorType,
} from "@langwatch/evaluator-contract";

import {
  guardrailEngineOf,
  type GuardrailEngineReading,
} from "./gateway-guardrail-engine.rules.ts";

/** Whether a version names a retired check, which the upgrade turns into a judge (ADR-286). */
export function isMovedByUpgrade({ type, config }: Pick<Evaluator, "type" | "config">): boolean {
  const { evaluatorType } = evaluatorConfigSchema.safeParse(config).data ?? {};
  return (
    type === "evaluator" &&
    typeof evaluatorType === "string" &&
    isRetiredEvaluatorType(evaluatorType)
  );
}

/** What a new guardrail may choose: a version the gateway runs, also once the upgrade moved it. */
export function newGuardrailEngineOf({
  evaluator,
  judgeKind,
}: {
  evaluator: Pick<Evaluator, "type" | "config" | "engine" | "workflowId">;
  /** The judge the upgrade gives a retired check in this project. */
  judgeKind: EvaluatorJudgeEngine["kind"];
}): GuardrailEngineReading {
  const today = guardrailEngineOf(evaluator);
  if (today.refusal || !isMovedByUpgrade(evaluator)) return today;
  return { engineKind: judgeKind, refusal: judgeKind === "llm_judge" ? "llm_judge" : null };
}
