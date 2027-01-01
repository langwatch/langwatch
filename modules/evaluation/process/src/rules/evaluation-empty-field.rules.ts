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

/** The setup error of a required field nothing maps, which fails every trace alike. */
export function unmappedFieldMessageOf({ field, name }: { field: string; name: string }): string {
  return `${field} is required for ${name} evaluator, map it in the online evaluation`;
}

/** Fields that hold a list; a mapping serialises an empty one as the text `[]`. */
const LIST_FIELDS: ReadonlySet<string> = new Set(["contexts", "expected_contexts", "conversation"]);

/** Sources that hold text a person wrote, where `[]` may be what they wrote. */
const TEXT_SOURCES: ReadonlySet<string> = new Set(["input", "output", "metadata"]);

/** An expected output mapped to a list, such as the trace's spans, is `[]` when that is empty. */
function holdsList({ field, source }: { field: string; source: string | undefined }): boolean {
  if (LIST_FIELDS.has(field)) return true;
  return field === "expected_output" && !!source && !TEXT_SOURCES.has(source);
}

/**
 * What a judge reads in place of the mapped values: no expected output for one from an empty list,
 * and the word `null` as text. The same `data` comes back when the mapped values already say so.
 */
export function judgedValuesOf({
  data,
  source,
}: {
  data: Record<string, unknown>;
  /** Where the mapping reads the expected output from. */
  source?: string | undefined;
}): { data: Record<string, unknown>; isNullText?: true } {
  const field = "expected_output";
  const isEmptyList = data[field] === "[]" && isEmptyValue({ field, value: data[field], source });
  const isNullText = Object.values(data).some(
    (value) => typeof value === "string" && value.trim() === "null",
  );
  return {
    data: isEmptyList ? { ...data, [field]: "" } : data,
    ...(isNullText ? { isNullText } : {}),
  };
}

/** Whether a field has no value; JSON text in a text field such as output is a value. */
export function isEmptyValue({
  field,
  value,
  source,
}: {
  field: string;
  value: unknown;
  /** Where the mapping reads the field from. */
  source?: string | undefined;
}): boolean {
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" || (text === "[]" && holdsList({ field, source }));
  }
  return Array.isArray(value) && value.length === 0;
}
