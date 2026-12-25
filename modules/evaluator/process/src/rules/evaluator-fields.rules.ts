/** The fields an evaluator reads and answers with, and the types a new one may name. */
import {
  codeEvaluatorConfigSchema,
  type Evaluator,
  type EvaluatorConfig,
  evaluatorConfigSchema,
  type EvaluatorField,
  EvaluatorInvalidTypeError,
  type EvaluatorWithFields,
  fieldType,
  findEvaluatorDefinitions,
  isRetiredEvaluatorType,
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

/** A built-in evaluator with the fields its catalogue entry names. */
export function builtInEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const evaluatorConfig = evaluatorConfigSchema.safeParse(evaluator.config);
  const evaluatorType =
    evaluatorConfig.success && typeof evaluatorConfig.data.evaluatorType === "string"
      ? evaluatorConfig.data.evaluatorType
      : undefined;
  const [definition] = evaluatorType ? findEvaluatorDefinitions(evaluatorType) : [];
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
  const outputFields = definition
    ? Object.keys(definition.result).map((identifier) => ({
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

/** A new evaluator cannot name a retired id; its template asks the same question (ADR-286). */
export function assertNotRetired({ evaluatorType }: EvaluatorConfig): void {
  if (typeof evaluatorType !== "string" || !isRetiredEvaluatorType(evaluatorType)) return;
  throw new EvaluatorInvalidTypeError(
    evaluatorType,
    `${evaluatorType} is no longer an evaluator. Create one from the "Replies in the right language" template instead.`,
  );
}
