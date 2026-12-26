import {
  AVAILABLE_EVALUATORS,
  codeEvaluatorConfigSchema,
  evaluatorConfigSchema,
  fieldType,
  standardEvaluatorOutputFields,
  type Evaluator,
  type EvaluatorField,
  type EvaluatorWithFields,
} from "@langwatch/evaluator-contract";

function evaluatorResultFieldType(identifier: string): string {
  if (identifier === "score") return "float";
  if (identifier === "passed") return "bool";

  return "str";
}

/** A code evaluator with the inputs and outputs its config declares. */
export function codeEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const config = codeEvaluatorConfigSchema.safeParse(evaluator.config);

  return {
    ...evaluator,
    fields: config.success ? config.data.inputs : [],
    outputFields: config.success ? config.data.outputs : [...standardEvaluatorOutputFields],
  };
}

/** A catalogue evaluator with the fields its definition reads and answers. */
export function builtInEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const evaluatorConfig = evaluatorConfigSchema.safeParse(evaluator.config);
  const evaluatorType =
    evaluatorConfig.success && typeof evaluatorConfig.data.evaluatorType === "string"
      ? evaluatorConfig.data.evaluatorType
      : undefined;
  const definition = evaluatorType
    ? AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS]
    : undefined;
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
