import { generate } from "@langwatch/ksuid";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { storedEvaluatorEngineSchema } from "./evaluator-engine.ts";

export const EVALUATOR_FEATURE_ID = "evaluator" as const;

const EVALUATOR_KSUID_RESOURCE = "evaluator";

/** The id a new evaluator gets: one scheme, where three used to be written. */
export const newEvaluatorId = (): string => generate(EVALUATOR_KSUID_RESOURCE).toString();
export const evaluatorTypeSchema = z.enum(["evaluator", "code", "workflow"]);
export type EvaluatorType = z.infer<typeof evaluatorTypeSchema>;

const evaluatorFieldSchemaDefinition = z
  .object({
    identifier: z.string().min(1),
    type: z.string().min(1),
    optional: z.boolean().optional(),
  })
  .strict();
export interface EvaluatorFieldSchema extends Named<typeof evaluatorFieldSchemaDefinition> {}
export const evaluatorFieldSchema: EvaluatorFieldSchema = evaluatorFieldSchemaDefinition;
export type EvaluatorField = z.infer<typeof evaluatorFieldSchema>;

const evaluatorConfigSchemaDefinition = z.record(z.string(), z.unknown());
export interface EvaluatorConfigSchema extends Named<typeof evaluatorConfigSchemaDefinition> {}
export const evaluatorConfigSchema: EvaluatorConfigSchema = evaluatorConfigSchemaDefinition;
export type EvaluatorConfig = z.infer<typeof evaluatorConfigSchema>;

/** What a reader names: the person behind a created or updated row. */
const evaluatorPersonViewSchemaDefinition = z.object({
  id: z.string(),
  name: z.string().nullable(),
});
export interface EvaluatorPersonViewSchema extends Named<
  typeof evaluatorPersonViewSchemaDefinition
> {}
export const evaluatorPersonViewSchema: EvaluatorPersonViewSchema =
  evaluatorPersonViewSchemaDefinition;
export type EvaluatorPersonView = z.infer<typeof evaluatorPersonViewSchema>;

const evaluatorSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1),
    slug: z.string().min(1).nullable(),
    type: evaluatorTypeSchema,
    config: z.json().nullable(),
    /** How this version judges; null until a write records it, read with readEvaluatorEngine. */
    engine: storedEvaluatorEngineSchema,
    workflowId: z.string().nullable(),
    /** The workflow version a workflow evaluator runs; null or absent runs the published one. */
    workflowVersionId: z.string().nullable().optional(),
    copiedFromEvaluatorId: z.string().nullable(),
    /** The template this evaluator was made from and its version, never re-synced (ADR-265). */
    templateId: z.string().nullable().optional(),
    templateVersion: z.number().int().positive().nullable().optional(),
    archivedAt: z.date().nullable(),
    createdAt: z.date(),
    updatedAt: z.date(),
    copyCount: z.number().int().nonnegative().optional(),
    _count: z.object({ copiedEvaluators: z.number().int().nonnegative() }).optional(),
    createdById: z.string().nullable().optional(),
    updatedById: z.string().nullable().optional(),
    /** The version this read shows: the latest unless a label or a version was asked for. */
    version: z.number().int().positive().nullable().optional(),
    labels: z
      .array(z.object({ label: z.string(), version: z.number().int().positive() }))
      .optional(),
    createdBy: evaluatorPersonViewSchema.nullable().optional(),
    updatedBy: evaluatorPersonViewSchema.nullable().optional(),
  })
  .strict();
export interface EvaluatorSchema extends Named<typeof evaluatorSchemaDefinition> {}
export const evaluatorSchema: EvaluatorSchema = evaluatorSchemaDefinition;
export type Evaluator = z.infer<typeof evaluatorSchema>;

export const standardEvaluatorOutputFields = [
  { identifier: "passed", type: "bool" },
  { identifier: "score", type: "float" },
  { identifier: "label", type: "str" },
] as const satisfies readonly EvaluatorField[];

/** One committed workflow version: its id and the number people read, such as "4". */
const evaluatorWorkflowVersionRefSchemaDefinition = z.object({
  id: z.string(),
  version: z.string(),
});
export interface EvaluatorWorkflowVersionRefSchema extends Named<
  typeof evaluatorWorkflowVersionRefSchemaDefinition
> {}
export const evaluatorWorkflowVersionRefSchema: EvaluatorWorkflowVersionRefSchema =
  evaluatorWorkflowVersionRefSchemaDefinition;
export type EvaluatorWorkflowVersionRef = z.infer<typeof evaluatorWorkflowVersionRefSchema>;

const evaluatorWithFieldsSchemaDefinition = evaluatorSchema
  .safeExtend({
    fields: z.array(evaluatorFieldSchema),
    outputFields: z.array(evaluatorFieldSchema),
    workflowName: z.string().optional(),
    workflowIcon: z.string().optional(),
    /** The workflow version a workflow evaluator runs and reads its fields from, when pinned. */
    workflowVersion: evaluatorWorkflowVersionRefSchema.optional(),
    /** The version its workflow publishes now; null when it publishes none. */
    publishedWorkflowVersion: evaluatorWorkflowVersionRefSchema.nullable().optional(),
  })
  .strict();
export interface EvaluatorWithFieldsSchema extends Named<
  typeof evaluatorWithFieldsSchemaDefinition
> {}
export const evaluatorWithFieldsSchema: EvaluatorWithFieldsSchema =
  evaluatorWithFieldsSchemaDefinition;
export type EvaluatorWithFields = z.infer<typeof evaluatorWithFieldsSchema>;

export type EvaluatorCategory =
  | "quality"
  | "rag"
  | "safety"
  | "policy"
  | "other"
  | "custom"
  | "similarity";

export type EvaluatorDefinition<_Type extends string = string> = {
  name: string;
  description: string;
  category: EvaluatorCategory;
  docsUrl?: string;
  isGuardrail: boolean;
  requiredFields: string[];
  optionalFields: string[];
  settings: Record<string, { description?: string; default: unknown }>;
  envVars: string[];
  result: {
    score?: { description: string };
    passed?: { description: string };
    label?: { description: string };
  };
};

export type CustomEvaluatorDefinition = {
  name: string;
  requiredFields: string[];
};

/** The catalogue's short presentation names are product vocabulary, not UI state. */
export const evaluatorDisplayNames: Readonly<Record<string, string>> = {
  "Azure Content Safety": "Content Safety",
  "OpenAI Moderation": "Moderation",
  "Azure Jailbreak Detection": "Jailbreak Detection",
  "Presidio PII Detection": "PII Detection",
  "Lingua Language Detection": "Language Detection",
  "Azure Prompt Shield": "Prompt Injection Detection",
};

export const evaluatorDisplayName = (name: string): string => evaluatorDisplayNames[name] ?? name;

export const fieldType = (fieldName: string): string =>
  ({
    contexts: "list",
    expected_contexts: "list",
    conversation: "list",
  })[fieldName] ?? "str";

function evaluatorSettingDefault({
  key,
  setting,
  resolved,
  fallback,
}: {
  key: string;
  setting: { readonly default: unknown };
  resolved: { defaultModel?: string | null; embeddingsModel?: string | null };
  fallback: { defaultModel: string; embeddingsModel: string };
}): unknown {
  if (!takesProjectModel({ default: setting.default })) return setting.default;
  if (key === "model") return resolved.defaultModel ?? fallback.defaultModel;
  if (key === "embeddings_model") return resolved.embeddingsModel ?? fallback.embeddingsModel;

  return setting.default;
}

/**
 * A provider-qualified default ("openai/…") takes the project's model; a fixed one, such as
 * moderation's "text-moderation-stable", keeps its own.
 */
export function takesProjectModel({ default: value }: { default: unknown }): boolean {
  return typeof value !== "string" || value.includes("/");
}

export function getEvaluatorDefaultSettings(
  definition: EvaluatorDefinition | CustomEvaluatorDefinition | undefined,
  resolved: { defaultModel?: string | null; embeddingsModel?: string | null } = {},
  fallback: { defaultModel: string; embeddingsModel: string } = {
    defaultModel: "openai/gpt-6-luna",
    embeddingsModel: "openai/text-embedding-3-small",
  },
): Record<string, unknown> {
  if (!definition || !("settings" in definition)) return {};
  return Object.fromEntries(
    Object.entries(definition.settings)
      .map(([key, setting]) => [key, evaluatorSettingDefault({ key, setting, resolved, fallback })])
      .filter(([, value]) => value !== undefined),
  );
}

/** Evaluator's lifecycle facts, which peers react to from their own side (§9). */
export const EVALUATOR_LIFECYCLE_PIPELINE_NAME = "evaluator_lifecycle" as const;
export const EVALUATOR_AGGREGATE_TYPE = "evaluator" as const;
export const EVALUATOR_DELETED_EVENT_TYPE = "lw.evaluator.deleted" as const;
export const EVALUATOR_DELETED_EVENT_VERSION = "2026-10-07" as const;

/** Ids only: a peer reads anything else through `EvaluatorApi`, never the event. */
const evaluatorDeletedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  evaluatorId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface EvaluatorDeletedEventDataSchema extends Named<
  typeof evaluatorDeletedEventDataSchemaDefinition
> {}
export const evaluatorDeletedEventDataSchema: EvaluatorDeletedEventDataSchema =
  evaluatorDeletedEventDataSchemaDefinition;
export type EvaluatorDeletedEventData = z.infer<typeof evaluatorDeletedEventDataSchema>;

export const EVALUATOR_CREATED_EVENT_TYPE = "lw.evaluator.created" as const;
export const EVALUATOR_CREATED_EVENT_VERSION = "2026-11-09" as const;

/** Ids only, as for deleted: a peer reads the evaluator itself through `EvaluatorApi`. */
const evaluatorCreatedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  evaluatorId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface EvaluatorCreatedEventDataSchema extends Named<
  typeof evaluatorCreatedEventDataSchemaDefinition
> {}
export const evaluatorCreatedEventDataSchema: EvaluatorCreatedEventDataSchema =
  evaluatorCreatedEventDataSchemaDefinition;
export type EvaluatorCreatedEventData = z.infer<typeof evaluatorCreatedEventDataSchema>;
