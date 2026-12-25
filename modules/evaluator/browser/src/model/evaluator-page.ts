import { isLlmJudgeEvaluator, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";

/** Whether a saved evaluator opens on its page: an LLM judge, code or PII detection. */
export function opensOnPage({ type, config }: { type?: string; config: unknown }): boolean {
  if (type === "code") return true;
  const evaluatorType = (config as { evaluatorType?: unknown } | null)?.evaluatorType;
  if (typeof evaluatorType !== "string") return false;
  return isLlmJudgeEvaluator(evaluatorType) || evaluatorType === PII_DETECTION_EVALUATOR;
}
