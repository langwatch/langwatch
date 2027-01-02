import {
  DEFAULT_TRACE_FIELDS,
  mappingStateSchema,
  SERVER_ONLY_THREAD_SOURCES,
  SERVER_ONLY_TRACE_SOURCES,
  THREAD_MAPPINGS,
  TRACE_EXPANSIONS,
  TRACE_MAPPINGS,
  type MappingState,
} from "@langwatch/dataset-contract";
import { modelSaveWarningsField } from "@langwatch/model-provider-contract";
import type { Named } from "@langwatch/module";
/** Wire shapes for `/api/monitors`, distinct from domain schemas. */
import { z } from "zod";

import {
  monitorDailyCapUsdSchema,
  monitorEndRuleSchema,
  monitorLevelInputSchema,
  monitorMatchPlanSchema,
  monitorQueryStatementSchema,
  monitorScheduleSchema,
} from "./monitor-query.ts";
import {
  monitorEvaluatorLabelSchema,
  monitorExecutionModeSchema,
  monitorMappingStateSchema,
  refusePreconditionsNoRunCanApply,
} from "./monitor.ts";

/** The query fields on a write: each left out keeps what the monitor has (ADR-235). */
const monitorRestQueryWriteFields = {
  query: monitorQueryStatementSchema
    .nullable()
    .optional()
    .describe(
      "The LangWatchQL statement the online evaluation runs on, with no LIMIT or time bounds. " +
        "Needs release_online_evaluations_editor on the project.",
    ),
  endRule: monitorEndRuleSchema
    .nullable()
    .optional()
    .describe(
      "When a conversation ends, at level conversation. A queried conversation with neither this " +
        "nor threadIdleTimeout never ends, so it is never judged: send one, such as the endRule " +
        "GET /api/v1/monitors/defaults?level=conversation answers.",
    ),
  schedule: monitorScheduleSchema
    .nullable()
    .optional()
    .describe("When a batch runs and over how many days, at level batch."),
  dailyCapUsd: monitorDailyCapUsdSchema
    .nullable()
    .optional()
    .describe("The most the online evaluation spends in a UTC day; null for no cap."),
};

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

/** A list of conditions a run can apply, refused by element otherwise. */
const monitorRestPreconditionsSchemaDefinition = z
  .array(z.unknown())
  .superRefine(refusePreconditionsNoRunCanApply);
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
    .describe(
      "When the monitor paused itself, because its evaluations mostly failed or because the " +
        "privacy settings hide what its query reads; for the second, from around when it stopped " +
        "judging. Null when it did not pause itself.",
    ),
  autoPausedReason: z.string().nullable().describe("Why the monitor paused itself, in words."),
  autoPausedCause: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The code of why the monitor paused itself: monitor_query_refused when the privacy settings " +
        "hide what its query reads, else the code of its most common error, such as " +
        "evaluator_free_evals_used_up. Null when it did not pause itself or the cause is not known.",
    ),
  evaluatorLabel: z
    .string()
    .nullable()
    .describe("The evaluator deploy label the monitor runs; null runs the latest version."),
  createdById: z.string().nullable().describe("The user who created the monitor, when recorded."),
  updatedById: z.string().nullable().describe("The user who changed the monitor last."),
  platformUrl: z.string().url(),
  query: monitorQueryStatementSchema
    .nullable()
    .optional()
    .describe("The LangWatchQL statement, where the project has the query fields."),
  endRule: monitorEndRuleSchema.nullable().optional(),
  schedule: monitorScheduleSchema.nullable().optional(),
  dailyCapUsd: z.number().nullable().optional(),
  cappedUntil: z
    .string()
    .nullable()
    .optional()
    .describe(
      "While in the future, the online evaluation reads as stopped by its daily cap or a budget until this time, the next UTC midnight at the latest. It records the last stop and is not a timer: the next run or batch window checks the limit again, so a raised budget can end the stop earlier, and a budget still spent after this time stops it again.",
    ),
  matchPlan: monitorMatchPlanSchema
    .nullable()
    .optional()
    .describe(
      "Which conditions run on the arriving trace and which need the conversation or the window.",
    ),
});
export interface MonitorRestResponseSchema extends Named<
  typeof monitorRestResponseSchemaDefinition
> {}
export const monitorRestResponseSchema: MonitorRestResponseSchema =
  monitorRestResponseSchemaDefinition;
export type MonitorRestResponse = z.infer<typeof monitorRestResponseSchema>;

const savedMonitorRestResponseSchemaDefinition = z.object({
  ...monitorRestResponseSchema.shape,
  warnings: modelSaveWarningsField,
});
export interface SavedMonitorRestResponseSchema extends Named<
  typeof savedMonitorRestResponseSchemaDefinition
> {}
/** What a create or an update answers: the saved item, and what to know of its model. */
export const savedMonitorRestResponseSchema: SavedMonitorRestResponseSchema =
  savedMonitorRestResponseSchemaDefinition;

const monitorRestCreateInputSchemaDefinition = z.object({
  name: z.string().min(1, "name is required"),
  enabled: z
    .boolean()
    .optional()
    .describe("Send false to save it switched off, so nothing is judged until it is enabled."),
  checkType: z.string().min(1, "checkType is required"),
  executionMode: monitorExecutionModeSchema.default("ON_MESSAGE"),
  preconditions: monitorRestPreconditionsSchema.default([]),
  parameters: z.record(z.string(), z.json()).default({}),
  mappings: monitorRestMappingsSchema,
  sample: z.number().min(0).max(1).default(1.0),
  evaluatorId: z.string().min(1).optional(),
  level: monitorLevelInputSchema
    .default("trace")
    .describe("trace, conversation (sent as thread before), or batch."),
  threadIdleTimeout: z.number().int().positive().nullable().optional(),
  evaluatorLabel: monitorEvaluatorLabelSchema
    .nullable()
    .optional()
    .describe("Run the evaluator at this deploy label, such as production; null runs the latest."),
  ...monitorRestQueryWriteFields,
});
export interface MonitorRestCreateInputSchema extends Named<
  typeof monitorRestCreateInputSchemaDefinition
> {}
export const monitorRestCreateInputSchema: MonitorRestCreateInputSchema =
  monitorRestCreateInputSchemaDefinition;

const monitorRestUpdateInputSchemaDefinition = z.object({
  name: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  checkType: z
    .string()
    .optional()
    .describe(
      "The evaluator's check type. Send it with a new evaluatorId, or the saved one is kept; " +
        "GET /api/v1/monitors/defaults?evaluatorId= answers it.",
    ),
  executionMode: monitorExecutionModeSchema.optional(),
  preconditions: monitorRestPreconditionsSchema.optional(),
  parameters: z.record(z.string(), z.json()).optional(),
  mappings: monitorRestMappingsSchema,
  sample: z.number().min(0).max(1).optional(),
  evaluatorId: z.string().min(1).nullable().optional(),
  level: monitorLevelInputSchema.optional(),
  threadIdleTimeout: z.number().int().positive().nullable().optional(),
  evaluatorLabel: monitorEvaluatorLabelSchema
    .nullable()
    .optional()
    .describe("Run the evaluator at this deploy label, such as production; null runs the latest."),
  ...monitorRestQueryWriteFields,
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

type MappedField = MappingState["mapping"][string];

/**
 * Whether new mappings send the judge anything the saved ones do not. No field at all is not less:
 * the evaluator's own fields are read then, which can be the whole trace.
 */
export function mappingsReadMore({ before, after }: { before: unknown; after: unknown }): boolean {
  const saved = fieldsOf(before);
  const next = fieldsOf(after);
  if (next.length === 0) return saved.length > 0;
  return !eachHasItsOwn({ fields: next, saved });
}

/**
 * Whether each field has a saved one of its own that covers it, in whatever order they are named:
 * one that is taken moves on when it can, and the same text sent twice needs two.
 */
function eachHasItsOwn({
  fields,
  saved,
}: {
  fields: readonly MappedField[];
  saved: readonly MappedField[];
}): boolean {
  const takenBy = new Map<number, MappedField>();
  const place = (field: MappedField, tried: Set<number>): boolean =>
    saved.some((wider, at) => {
      if (tried.has(at) || !covers({ wider, field })) return false;
      tried.add(at);
      const holder = takenBy.get(at);
      if (holder && !place(holder, tried)) return false;
      takenBy.set(at, field);
      return true;
    });
  return fields.every((field) => place(field, new Set()));
}

function fieldsOf(mappings: unknown): MappedField[] {
  const parsed = mappingStateSchema.safeParse(mappings);
  if (!parsed.success) return [];
  return Object.values(parsed.data.mapping).filter(({ source }) => source !== "");
}

/** Whether a saved field already sends at least what the new one asks for. */
function covers({ wider, field }: { wider: MappedField; field: MappedField }): boolean {
  const isSameSource =
    wider.source === field.source && (wider.type ?? "trace") === (field.type ?? "trace");
  const isWithin = (["key", "subkey"] as const).every(
    (part) => !wider[part] || wider[part] === field[part],
  );
  const isShorter = maxTokensOf(field) <= maxTokensOf(wider);
  return isSameSource && isWithin && isShorter && picksWithin({ wider, field });
}

/** With none picked the reader sends a set of its own, so that covers only itself. */
function picksWithin({ wider, field }: { wider: MappedField; field: MappedField }): boolean {
  const picked = new Set<string>(selectedFieldsOf(wider));
  const asked = selectedFieldsOf(field);
  if (picked.size === 0 || asked.length === 0) return picked.size === asked.length;
  return asked.every((name) => picked.has(name));
}

/** The fields a thread's traces send when none is picked are named, so they can be compared. */
function selectedFieldsOf({ source, selectedFields = [] }: MappedField): readonly string[] {
  if (source === "traces" && selectedFields.length === 0) return DEFAULT_TRACE_FIELDS;
  return selectedFields;
}

function maxTokensOf(field: MappedField): number {
  return ("maxTokens" in field ? field.maxTokens : undefined) ?? Infinity;
}
