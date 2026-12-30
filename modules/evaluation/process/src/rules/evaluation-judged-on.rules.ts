import type { EvaluationExecutionResult, EvaluationJudgedOn } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

type JudgedOnResult = SingleEvaluationResult & { judgedOn?: EvaluationJudgedOn };

/** The result with what its judge read; one that read text alone, or judged nothing, says none. */
export function withJudgedOn<Result extends SingleEvaluationResult>({
  result,
  judgedOn,
}: {
  result: Result;
  judgedOn: EvaluationJudgedOn;
}): Result & { judgedOn?: EvaluationJudgedOn } {
  return result.status === "processed" && judgedOn !== "text" ? { ...result, judgedOn } : result;
}

/** What a result says its judge read; empty on one that says nothing. */
export function judgedOnFieldOf(
  result: SingleEvaluationResult,
): Pick<EvaluationExecutionResult, "judgedOn"> {
  const { judgedOn } = result as JudgedOnResult;
  return judgedOn ? { judgedOn } : {};
}
