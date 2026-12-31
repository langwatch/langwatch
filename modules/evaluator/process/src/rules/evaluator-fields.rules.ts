/** The fields an evaluator reads and answers with, and the types a new one may name. */
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  agentEngineOfSettings,
  codeEvaluatorConfigSchema,
  type Evaluator,
  type EvaluatorConfig,
  evaluatorConfigSchema,
  type EvaluatorDefinition,
  type EvaluatorField,
  type EvaluatorJudgeResultType,
  evaluatorOwnSettingsOf,
  EvaluatorInvalidTypeError,
  type EvaluatorWithFields,
  fieldType,
  findEvaluatorDefinitions,
  findFieldDefinitions,
  isLlmJudgeEvaluator,
  isRetiredEvaluatorType,
  judgeTextOf,
  optionalPromptVariablesOf,
  promptVariablesOf,
  refusedEvaluatorTypeMessage,
  retiredEvaluatorDefinitions,
  standardEvaluatorOutputFields,
} from "@langwatch/evaluator-contract";

function evaluatorResultFieldType(identifier: string): string {
  if (identifier === "score") return "float";
  if (identifier === "passed") return "bool";

  return "str";
}

/** A code evaluator with the fields its own config declares. */
export function codeEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const config = codeEvaluatorConfigSchema.safeParse(evaluator.config);

  return {
    ...evaluator,
    fields: config.success ? config.data.inputs : [],
    outputFields: config.success ? config.data.outputs : [...standardEvaluatorOutputFields],
  };
}

/** The LLM judge whose answer fields an agent judge of each result type shares. */
const ANSWERS_AS: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail: "langevals/llm_boolean",
  score: "langevals/llm_score",
  category: "langevals/llm_category",
};

/** The definition whose results an evaluator answers with: an agent judge's follow its settings. */
function findAnswerDefinitions({
  evaluatorType,
  settings,
}: EvaluatorConfig): EvaluatorDefinition[] {
  if (typeof evaluatorType !== "string") return [];
  if (evaluatorType !== AGENT_JUDGE_EVALUATOR_TYPE) return findEvaluatorDefinitions(evaluatorType);
  return findEvaluatorDefinitions(ANSWERS_AS[agentEngineOfSettings(settings).resultType]);
}

/** A built-in evaluator with the fields its catalogue entry names. */
export function builtInEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const evaluatorConfig = evaluatorConfigSchema.safeParse(evaluator.config);
  const evaluatorType =
    evaluatorConfig.success && typeof evaluatorConfig.data.evaluatorType === "string"
      ? evaluatorConfig.data.evaluatorType
      : undefined;
  const [definition] = evaluatorType ? findFieldDefinitions(evaluatorType) : [];
  const fields: EvaluatorField[] = definition
    ? [
        ...definition.requiredFields.map((identifier) => ({
          identifier,
          type: fieldType(identifier),
        })),
        ...definition.optionalFields.map((identifier) => ({
          identifier,
          type: fieldType(identifier),
          optional: true,
        })),
      ]
    : [];
  const [answers] = evaluatorConfig.success ? findAnswerDefinitions(evaluatorConfig.data) : [];
  const outputFields = answers
    ? Object.keys(answers.result).map((identifier) => ({
        identifier,
        type: evaluatorResultFieldType(identifier),
      }))
    : [...standardEvaluatorOutputFields];

  return {
    ...evaluator,
    fields,
    outputFields: outputFields.length ? outputFields : [...standardEvaluatorOutputFields],
  };
}

/** Whether a stored evaluator is one of the LLM judges, by the type its config names. */
export function isLlmJudgeRow({ type, config }: Pick<Evaluator, "type" | "config">): boolean {
  const parsed = evaluatorConfigSchema.safeParse(config);
  const evaluatorType = parsed.success ? parsed.data.evaluatorType : undefined;
  return (
    type === "evaluator" && typeof evaluatorType === "string" && isLlmJudgeEvaluator(evaluatorType)
  );
}

/**
 * A judge the upgrade wrote, with the fields its retired evaluator required still required while
 * the judge's prompt reads them outside a condition (ADR-286), as its runs require them.
 */
export function movedJudgeWithFields({
  evaluator,
  retiredType,
}: {
  evaluator: EvaluatorWithFields;
  retiredType: string;
}): EvaluatorWithFields {
  const [definition] = retiredEvaluatorDefinitions(retiredType);
  if (!definition) return evaluator;
  const own = evaluatorOwnSettingsOf(evaluator.config);
  const prompt = judgeTextOf(own.kind === "none" ? undefined : own.settings);
  const optional = new Set(optionalPromptVariablesOf(prompt));
  const read = new Set(promptVariablesOf(prompt).filter((name) => !optional.has(name)));
  const required = definition.requiredFields.filter((name) => read.has(name));
  const fields = required.map((identifier) => ({ identifier, type: fieldType(identifier) }));
  const others = evaluator.fields.filter(({ identifier }) => !required.includes(identifier));
  return { ...evaluator, fields: [...fields, ...others] };
}

/** A new evaluator cannot name a retired id; its template asks the same question (ADR-286). */
export function assertNotRetired({ evaluatorType }: EvaluatorConfig): void {
  if (typeof evaluatorType !== "string" || !isRetiredEvaluatorType(evaluatorType)) return;
  throw new EvaluatorInvalidTypeError(evaluatorType, refusedEvaluatorTypeMessage(evaluatorType));
}
