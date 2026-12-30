/**
 * The required fields a built-in check gives no verdict without. Any other required field may be
 * empty on a trace: the check judges the empty text or list, as its evaluator always did.
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
const FIELDS_NEEDED: Readonly<Record<string, readonly string[]>> = {
  "azure/jailbreak": ["input"],
  "azure/prompt_injection": ["input"],
  "langevals/off_topic": ["input"],
  "langevals/pairwise_compare": ["candidate_a_output", "candidate_b_output"],
  "langevals/query_resolution": ["conversation"],
  "langevals/sentiment": ["input"],
  "lingua/language_detection": ["output"],
  "ragas/bleu_score": ["expected_output"],
  "ragas/faithfulness": ["output"],
  "ragas/response_context_recall": ["expected_output"],
  "ragas/response_relevancy": ["input", "output"],
  "ragas/rouge_score": ["expected_output"],
  "ragas/sql_query_equivalence": ["expected_contexts"],
  "ragas/summarization_score": ["contexts"],
};

/** The fields a trace is skipped without, before the check is asked. */
export function fieldsNeededBy(evaluatorType: string): readonly string[] {
  return Object.hasOwn(FIELDS_NEEDED, evaluatorType) ? (FIELDS_NEEDED[evaluatorType] ?? []) : [];
}
