/** The categories evaluator's pickers group the evaluator types under. */
export type EvaluatorCategoryId = "expected_answer" | "llm_judge" | "rag" | "quality" | "safety";

export const evaluatorCategoryNames: Record<EvaluatorCategoryId, string> = {
  expected_answer: "Expected Answer",
  llm_judge: "LLM as Judge",
  rag: "RAG Quality",
  quality: "Quality Aspects",
  safety: "Safety",
};

export function isEvaluatorCategoryId(value: string | undefined): value is EvaluatorCategoryId {
  return value !== undefined && Object.hasOwn(evaluatorCategoryNames, value);
}
