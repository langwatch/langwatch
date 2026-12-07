import type { Named } from "@langwatch/module";
import { z } from "zod";

import { SchemaVersion, datasetColumnTypeSchema } from "./prompt.enums.ts";

/** Postgres text columns refuse U+0000 (22021), so the boundary refuses it as invalid. */
export const nulFreeStringSchema = z
  .string()
  .refine((value) => !value.includes("\u0000"), "Must not contain a null byte");

/** Parameter types a prompt input may declare; shared between studio and contract. */
export const LlmConfigInputTypes = [
  "str",
  "float",
  "bool",
  "image",
  "file",
  "list",
  "list[str]",
  "list[float]",
  "list[int]",
  "list[bool]",
  "dict",
  "chat_messages",
] as const;
/** The parameter types a prompt output may declare. */
export const LlmConfigOutputTypes = ["str", "float", "bool", "json_schema"] as const;

/** One declared input parameter type. */
export type LlmConfigInputType = (typeof LlmConfigInputTypes)[number];

/** One declared output parameter type. */
export type LlmConfigOutputType = (typeof LlmConfigOutputTypes)[number];

const nodeDatasetSchemaDefinition = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  inline: z
    .object({
      records: z.record(z.string(), z.array(z.unknown())),
      columnTypes: z.array(
        z.object({
          id: z.string().optional(),
          name: z.string(),
          type: datasetColumnTypeSchema,
        }),
      ),
    })
    .optional(),
});
export interface NodeDatasetSchema extends Named<typeof nodeDatasetSchemaDefinition> {}
export const nodeDatasetSchema: NodeDatasetSchema = nodeDatasetSchemaDefinition;

/**
 * Schema for prompt configuration handles
 * Validates handle format: 'identifier' or 'namespace/identifier'
 * Only allows lowercase letters, numbers, hyphens, underscores and up to one slash
 */
export const handleSchema = z
  .string()
  .regex(
    /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?$/,
    "Handle should be in the 'identifier' or 'namespace/identifier' format. Only lowercase letters, numbers, hyphens, underscores and up to one slash are allowed.",
  );

/**
 * Schema for LLM message objects
 * Defines the structure for conversation messages with role and content
 */
const messageSchemaDefinition = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: nulFreeStringSchema,
});
export interface MessageSchema extends Named<typeof messageSchemaDefinition> {}
export const messageSchema: MessageSchema = messageSchemaDefinition;

/**
 * Schema for prompt configuration input parameters
 * Defines input fields that can be used in prompt templates
 */
const inputsSchemaDefinition = z.object({
  identifier: nulFreeStringSchema.min(1, "Identifier cannot be empty"),
  type: z.enum(LlmConfigInputTypes),
});
export interface InputsSchema extends Named<typeof inputsSchemaDefinition> {}
export const inputsSchema: InputsSchema = inputsSchemaDefinition;

// JSON Schema allows a single type or a non-empty list of distinct types.
// Keep accepting existing scalar names while validating the new list form.
const jsonSchemaType = z.union([
  z.string().min(1, "Type cannot be empty"),
  z
    .array(z.enum(["array", "boolean", "integer", "null", "number", "object", "string"]))
    .min(1)
    .refine((types) => new Set(types).size === types.length, "JSON Schema types must be unique"),
]);

/**
 * Schema for prompt configuration output parameters
 * Defines expected output structure and validation rules
 * Includes optional JSON schema for structured outputs
 */
const outputsSchemaDefinition = z.object({
  identifier: nulFreeStringSchema.min(1, "Identifier cannot be empty"),
  type: z.enum(LlmConfigOutputTypes),
  json_schema: z
    .object({
      type: jsonSchemaType,
    })
    .passthrough()
    .optional(),
});
export interface OutputsSchema extends Named<typeof outputsSchemaDefinition> {}
export const outputsSchema: OutputsSchema = outputsSchemaDefinition;

/**
 * Schema for prompting technique configuration
 * Supports different prompting strategies like few-shot learning
 * Can include demonstration datasets for technique implementation
 */
const promptingTechniqueSchemaDefinition = z.object({
  type: z.enum(["few_shot", "in_context", "chain_of_thought"]),
  demonstrations: nodeDatasetSchema.optional(),
});
export interface PromptingTechniqueSchema extends Named<
  typeof promptingTechniqueSchemaDefinition
> {}
export const promptingTechniqueSchema: PromptingTechniqueSchema =
  promptingTechniqueSchemaDefinition;

/**
 * Schema for prompt configuration name
 * Validates that the name is not empty and meets basic requirements
 */
export const nameSchema = z
  .string()
  .min(1, "Name cannot be empty")
  .max(255, "Name cannot exceed 255 characters");

/**
 * Schema for prompt configuration scope
 * Defines the visibility and access level of the prompt configuration
 */
export const scopeSchema = z.enum(["PROJECT", "ORGANIZATION"]);

/**
 * Schema for commit message
 */
export const commitMessageSchema = nulFreeStringSchema;

/**
 * Schema for prompt configuration version
 */
export const versionSchema = z.number().min(0, "Version must be greater than or equal to 0");

/**
 * Schema for response format specification
 * Used to define structured output formats for LLM responses
 */
const responseFormatSchemaDefinition = z.object({
  type: z.enum(["json_schema"]),
  json_schema: z
    .object({
      name: z.string(),
      schema: z.object({}).passthrough(),
    })
    .nullable(),
});
export interface ResponseFormatSchema extends Named<typeof responseFormatSchemaDefinition> {}
export const responseFormatSchema: ResponseFormatSchema = responseFormatSchemaDefinition;

/**
 * Schema for model name
 */
export const modelNameSchema = nulFreeStringSchema;

/**
 * Schema for schema version
 */
export const schemaVersionSchema = z.nativeEnum(SchemaVersion);

/**
 * Derives response_format from the outputs array.
 * This is the single source of truth: if an output has type "json_schema",
 * we construct the OpenAI-compatible response_format from it.
 */
export function deriveResponseFormatFromOutputs(
  outputs: z.infer<typeof outputsSchema>[],
): z.infer<typeof responseFormatSchema> | undefined {
  const jsonSchemaOutput = outputs.find((o) => o.type === "json_schema" && o.json_schema);
  if (!jsonSchemaOutput?.json_schema) return undefined;

  return {
    type: "json_schema",
    json_schema: {
      name: jsonSchemaOutput.identifier,
      schema: jsonSchemaOutput.json_schema,
    },
  };
}

// Registered under a stable component ref: the schema is recursive (arrays
// and records of itself), and the OpenAPI generator can only express a
// recursive schema as a named $ref; unregistered recursion is a hard error
// at spec build time.
const jsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    nulFreeStringSchema,
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);

const runtimeParametersSchemaDefinition = z.record(z.string(), jsonValue).default({});
export interface RuntimeParametersSchema extends Named<typeof runtimeParametersSchemaDefinition> {}
export const runtimeParametersSchema: RuntimeParametersSchema = runtimeParametersSchemaDefinition;

/** Runtime parameters with no default: an update that omits them keeps the stored ones. */
const runtimeParametersUpdateSchemaDefinition = z.record(z.string(), jsonValue);
export interface RuntimeParametersUpdateSchema extends Named<
  typeof runtimeParametersUpdateSchemaDefinition
> {}
export const runtimeParametersUpdateSchema: RuntimeParametersUpdateSchema =
  runtimeParametersUpdateSchemaDefinition;

/**
 * Extended runtime input schema including a value for execution time.
 * Single Responsibility: Add value-carrying variant of inputs for runtime usage.
 */
const inputWithValueSchemaDefinition = inputsSchema.safeExtend({
  value: z.any().optional(),
});
export interface InputWithValueSchema extends Named<typeof inputWithValueSchemaDefinition> {}
export const inputWithValueSchema: InputWithValueSchema = inputWithValueSchemaDefinition;

/**
 * Array schema for variables passed at runtime to executions.
 * Single Responsibility: Validate the variables payload shape.
 */
const runtimeInputsSchemaDefinition = z.array(inputWithValueSchema);
export interface RuntimeInputsSchema extends Named<typeof runtimeInputsSchemaDefinition> {}
export const runtimeInputsSchema: RuntimeInputsSchema = runtimeInputsSchemaDefinition;
