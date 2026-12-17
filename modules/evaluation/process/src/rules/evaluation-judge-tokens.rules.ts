import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

/** The input tokens a judge call sent, cached ones included, and those the prompt cache served. */
export type JudgeTokens = NonNullable<EvaluationExecutionResult["judgeTokens"]>;

/** A judged result carrying its judge call's input tokens (ADR-249). */
export type JudgeTokensResult = SingleEvaluationResult & { judgeTokens?: JudgeTokens };

/** One judge call's disjoint token counts, as the model provider reports them. */
type JudgeInputUsage = {
  inputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
};

/** The result with its judge call's input tokens; a call that sent none carries nothing. */
export function withJudgeTokens({
  result,
  usage,
}: {
  result: SingleEvaluationResult;
  usage: JudgeInputUsage;
}): JudgeTokensResult {
  const input = usage.inputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens;
  if (input <= 0) return result;
  return { ...result, judgeTokens: { input, cacheRead: usage.cacheReadInputTokens } };
}

/** The judge tokens a result carries; empty on a result that recorded none. */
export function judgeTokensFieldOf(result: SingleEvaluationResult): { judgeTokens?: JudgeTokens } {
  const { judgeTokens } = result as JudgeTokensResult;
  return judgeTokens ? { judgeTokens } : {};
}
