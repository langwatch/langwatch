import {
  mappingStateSchema,
  SERVER_ONLY_THREAD_SOURCES,
  SERVER_ONLY_TRACE_SOURCES,
  THREAD_MAPPINGS,
  TRACE_EXPANSIONS,
  TRACE_MAPPINGS,
} from "@langwatch/dataset-contract";
import type { Named } from "@langwatch/module";
/** Wire shapes for `/api/monitors`, distinct from domain schemas. */
import { z } from "zod";

import {
  monitorEvaluatorLabelSchema,
  monitorExecutionModeSchema,
  monitorMappingStateSchema,
} from "./monitor.ts";

const monitorRestIdParamsSchemaDefinition = z.object({
  id: z.string().min(1).describe("The monitor id."),
});
export interface MonitorRestIdParamsSchema extends Named<
  typeof monitorRestIdParamsSchemaDefinition
> {}
export const monitorRestIdParamsSchema: MonitorRestIdParamsSchema =
  monitorRestIdParamsSchemaDefinition;

const TRACE_SOURCES = [...Object.keys(TRACE_MAPPINGS), ...SERVER_ONLY_TRACE_SOURCES].join(", ");
const THREAD_SOURCES = [...Object.keys(THREAD_MAPPINGS), ...SERVER_ONLY_THREAD_SOURCES].join(", ");
const EXPANSIONS = Object.keys(TRACE_EXPANSIONS).join(", ");

/** Each mapped field in the shape the evaluation runtime reads, refused by field name otherwise. */
function refuseFieldsTheRuntimeCannotRead(
  mapping: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  const fieldSchema = mappingStateSchema.shape.mapping.valueType;
  for (const [field, entry] of Object.entries(mapping)) {
    if (fieldSchema.validate(entry)) continue;
    ctx.addIssue({
      code: "custom",
      path: [field],
      message:
        `Mapping "${field}" is not one the evaluator can read: send { "source": "<source>" }, ` +
        `optionally with "key" and "subkey". Trace sources: ${TRACE_SOURCES}. ` +
        `Thread sources, with "type": "thread": ${THREAD_SOURCES}.`,
    });
  }
}

/**
 * Nullable and optional as on main; a legacy `{}` reads as an empty mapping and an
 * absent `expansions` is none. Checked at the door against the runtime's shape, so a
 * mapping no run could use is refused by field instead of failing every run.
 */
const monitorRestMappingsSchemaDefinition = z.preprocess(
  (value) => {
    if (value === null || value === undefined) return value;
    if (typeof value !== "object" || Array.isArray(value) || !("mapping" in value)) {
      return { mapping: {}, expansions: [] };
    }
    return "expansions" in value ? value : { ...value, expansions: [] };
  },
  z
    .object({
      mapping: monitorMappingStateSchema.shape.mapping.superRefine(
        refuseFieldsTheRuntimeCannotRead,
      ),
      expansions: monitorMappingStateSchema.shape.expansions.superRefine((expansions, ctx) => {
        const runtimeExpansions = mappingStateSchema.shape.expansions;
        if (runtimeExpansions.validate(expansions)) return;
        ctx.addIssue({ code: "custom", message: `Expansions must be among: ${EXPANSIONS}.` });
      }),
    })
    .nullable()
    .optional(),
);
export interface MonitorRestMappingsSchema extends Named<
  typeof monitorRestMappingsSchemaDefinition
> {}
export const monitorRestMappingsSchema: MonitorRestMappingsSchema =
  monitorRestMappingsSchemaDefinition;

/** Any JSON list, as main accepted and stored. */
const monitorRestPreconditionsSchemaDefinition = z.array(z.unknown());
export interface MonitorRestPreconditionsSchema extends Named<
  typeof monitorRestPreconditionsSchemaDefinition
> {}
export const monitorRestPreconditionsSchema: MonitorRestPreconditionsSchema =
  monitorRestPreconditionsSchemaDefinition;

const monitorRestResponseSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  checkType: z.string(),
  enabled: z.boolean(),
  executionMode: monitorExecutionModeSchema,
  sample: z.number(),
  level: z.string(),
  evaluatorId: z.string().nullable(),
  preconditions: z.unknown(),
  parameters: z.unknown(),
  mappings: z.unknown().nullable(),
  threadIdleTimeout: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  autoPausedAt: z
    .string()
    .nullable()
    .describe("When the monitor paused itself because its evaluations mostly failed."),
  autoPausedReason: z.string().nullable().describe("Why the monitor paused itself."),
  evaluatorLabel: z
    .string()
    .nullable()
    .describe("The evaluator deploy label the monitor runs; null runs the latest version."),
  createdById: z.string().nullable().describe("The user who created the monitor, when recorded."),
  updatedById: z.string().nullable().describe("The user who changed the monitor last."),
  platformUrl: z.string().url(),
});
export interface MonitorRestResponseSchema extends Named<
  typeof monitorRestResponseSchemaDefinition
> {}
export const monitorRestResponseSchema: MonitorRestResponseSchema =
  monitorRestResponseSchemaDefinition;
export type MonitorRestResponse = z.infer<typeof monitorRestResponseSchema>;

const monitorRestCreateInputSchemaDefinition = z.object({
  name: z.string().min(1, "name is required"),
  checkType: z.string().min(1, "checkType is required"),
  executionMode: monitorExecutionModeSchema.default("ON_MESSAGE"),
  preconditions: monitorRestPreconditionsSchema.default([]),
  parameters: z.record(z.string(), z.json()).default({}),
  mappings: monitorRestMappingsSchema,
  sample: z.number().min(0).max(1).default(1.0),
  evaluatorId: z.string().min(1).optional(),
  level: z.enum(["trace", "thread"]).default("trace"),
  threadIdleTimeout: z.number().int().positive().nullable().optional(),
  evaluatorLabel: monitorEvaluatorLabelSchema
    .nullable()
    .optional()
    .describe("Run the evaluator at this deploy label, such as production; null runs the latest."),
});
export interface MonitorRestCreateInputSchema extends Named<
  typeof monitorRestCreateInputSchemaDefinition
> {}
export const monitorRestCreateInputSchema: MonitorRestCreateInputSchema =
  monitorRestCreateInputSchemaDefinition;

const monitorRestUpdateInputSchemaDefinition = z.object({
  name: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  checkType: z.string().optional(),
  executionMode: monitorExecutionModeSchema.optional(),
  preconditions: monitorRestPreconditionsSchema.optional(),
  parameters: z.record(z.string(), z.json()).optional(),
  mappings: monitorRestMappingsSchema,
  sample: z.number().min(0).max(1).optional(),
  evaluatorId: z.string().min(1).nullable().optional(),
  level: z.enum(["trace", "thread"]).optional(),
  threadIdleTimeout: z.number().int().positive().nullable().optional(),
  evaluatorLabel: monitorEvaluatorLabelSchema
    .nullable()
    .optional()
    .describe("Run the evaluator at this deploy label, such as production; null runs the latest."),
});
export interface MonitorRestUpdateInputSchema extends Named<
  typeof monitorRestUpdateInputSchemaDefinition
> {}
export const monitorRestUpdateInputSchema: MonitorRestUpdateInputSchema =
  monitorRestUpdateInputSchemaDefinition;

const monitorRestToggleInputSchemaDefinition = z.object({ enabled: z.boolean() });
export interface MonitorRestToggleInputSchema extends Named<
  typeof monitorRestToggleInputSchemaDefinition
> {}
export const monitorRestToggleInputSchema: MonitorRestToggleInputSchema =
  monitorRestToggleInputSchemaDefinition;
const monitorRestToggledSchemaDefinition = z.object({ id: z.string(), enabled: z.boolean() });
export interface MonitorRestToggledSchema extends Named<
  typeof monitorRestToggledSchemaDefinition
> {}
export const monitorRestToggledSchema: MonitorRestToggledSchema =
  monitorRestToggledSchemaDefinition;
const monitorRestDeletedSchemaDefinition = z.object({ id: z.string(), deleted: z.boolean() });
export interface MonitorRestDeletedSchema extends Named<
  typeof monitorRestDeletedSchemaDefinition
> {}
export const monitorRestDeletedSchema: MonitorRestDeletedSchema =
  monitorRestDeletedSchemaDefinition;
