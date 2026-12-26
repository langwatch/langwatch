import type { Named } from "@langwatch/module";
import { z } from "zod";

export const EXPERIMENT_TYPES = [
  "DSPY",
  "BATCH_EVALUATION",
  "BATCH_EVALUATION_V2",
  "EVALUATIONS_V3",
] as const;

export const experimentTypeSchema = z.enum(EXPERIMENT_TYPES);
export type ExperimentType = z.infer<typeof experimentTypeSchema>;

/** How the evaluations list names an experiment's kind, matching the browser's "Ran via" labels. */
export const EXPERIMENT_LIST_KINDS = [
  "SDK",
  "Batch experiment",
  "DSPy optimization",
  "Workbench",
  "Legacy live workflow",
  "LLM app experiment",
  "Prompt experiment",
  "Evaluator experiment",
  "Vulnerability scan",
] as const;
export const experimentListKindSchema = z.enum(EXPERIMENT_LIST_KINDS);
export type ExperimentListKind = (typeof EXPERIMENT_LIST_KINDS)[number];

export const EXPERIMENT_LIST_TYPE_LABELS: Record<ExperimentType, ExperimentListKind> = {
  BATCH_EVALUATION_V2: "SDK",
  BATCH_EVALUATION: "Batch experiment",
  DSPY: "DSPy optimization",
  EVALUATIONS_V3: "Workbench",
};

export const EXPERIMENT_LIST_TASK_LABELS: Record<string, ExperimentListKind> = {
  real_time: "Legacy live workflow",
  llm_app: "LLM app experiment",
  prompt_creation: "Prompt experiment",
  custom_evaluator: "Evaluator experiment",
  scan: "Vulnerability scan",
};

export const EXPERIMENT_LIST_RUN_STATUSES = ["running", "completed", "stopped"] as const;
export const experimentListRunStatusSchema = z.enum(EXPERIMENT_LIST_RUN_STATUSES);
export type ExperimentListRunStatus = (typeof EXPERIMENT_LIST_RUN_STATUSES)[number];

const experimentSchemaDefinition = z.object({
  id: z.string(),
  name: z.string().nullable(),
  type: experimentTypeSchema,
  slug: z.string(),
  projectId: z.string(),
  workflowId: z.string().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  archivedAt: z.date().nullable(),
  workbenchState: z.json().nullable(),
  /**
   * The monotonic counter behind the workbench compare-and-set. Every accepted
   * write bumps it by one, and a writer names the version it read so a write
   * against a stale one is refused. Rows that predate the counter read 0.
   */
  workbenchVersion: z.number(),
});
export interface ExperimentSchema extends Named<typeof experimentSchemaDefinition> {}
export const experimentSchema: ExperimentSchema = experimentSchemaDefinition;
export type Experiment = z.infer<typeof experimentSchema>;

const experimentLookupSchemaDefinition = z.object({
  projectId: z.string(),
  id: z.string(),
});
export interface ExperimentLookupSchema extends Named<typeof experimentLookupSchemaDefinition> {}
export const experimentLookupSchema: ExperimentLookupSchema = experimentLookupSchemaDefinition;
export type ExperimentLookup = z.infer<typeof experimentLookupSchema>;

const experimentSlugLookupSchemaDefinition = z.object({
  projectId: z.string(),
  slug: z.string(),
});
export interface ExperimentSlugLookupSchema extends Named<
  typeof experimentSlugLookupSchemaDefinition
> {}
export const experimentSlugLookupSchema: ExperimentSlugLookupSchema =
  experimentSlugLookupSchemaDefinition;
export type ExperimentSlugLookup = z.infer<typeof experimentSlugLookupSchema>;

const experimentPageInputSchemaDefinition = z.object({
  projectId: z.string(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive().max(200),
});
export interface ExperimentPageInputSchema extends Named<
  typeof experimentPageInputSchemaDefinition
> {}
export const experimentPageInputSchema: ExperimentPageInputSchema =
  experimentPageInputSchemaDefinition;
export type ExperimentPageInput = z.infer<typeof experimentPageInputSchema>;

const experimentPageSchemaDefinition = z.object({
  experiments: z.array(experimentSchema),
  totalHits: z.number().int().nonnegative(),
});
export interface ExperimentPageSchema extends Named<typeof experimentPageSchemaDefinition> {}
export const experimentPageSchema: ExperimentPageSchema = experimentPageSchemaDefinition;
export type ExperimentPage = z.infer<typeof experimentPageSchema>;

const saveExperimentInputSchemaDefinition = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string().nullable(),
  type: experimentTypeSchema,
  requestedSlug: z.string().min(1),
  /** `exact` takes the requested slug or fails on a collision, for a caller that re-reads it. */
  slugMode: z.enum(["deduplicate", "preserve-existing", "exact"]),
  workflowId: z.string().nullable().optional(),
  workbenchState: z.json().nullable(),
});
export interface SaveExperimentInputSchema extends Named<
  typeof saveExperimentInputSchemaDefinition
> {}
export const saveExperimentInputSchema: SaveExperimentInputSchema =
  saveExperimentInputSchemaDefinition;
export type SaveExperimentInput = z.infer<typeof saveExperimentInputSchema>;

const findOrCreateWorkflowExperimentInputSchemaDefinition = z.object({
  projectId: z.string(),
  workflowId: z.string(),
  name: z.string().min(1),
  workbenchState: z.json(),
});
export interface FindOrCreateWorkflowExperimentInputSchema extends Named<
  typeof findOrCreateWorkflowExperimentInputSchemaDefinition
> {}
export const findOrCreateWorkflowExperimentInputSchema: FindOrCreateWorkflowExperimentInputSchema =
  findOrCreateWorkflowExperimentInputSchemaDefinition;
export type FindOrCreateWorkflowExperimentInput = z.infer<
  typeof findOrCreateWorkflowExperimentInputSchema
>;

/**
 * Experiment's erasure facts (ADR-217): it erases its run items of traces deleted forever and
 * records these facts on its own pipeline; trace folds them as the owner's progress or failure.
 */
export const EXPERIMENT_TRACE_ERASURE_PIPELINE_NAME = "experiment_trace_erasure" as const;
export const EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE = "experiment_trace_erasure" as const;
export const EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.experiment.trace_rows_erased" as const;
/** Its retries for a marked chunk ran out; trace folds it as the owner's failure. */
export const EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.experiment.trace_rows_erase_failed" as const;
export const EXPERIMENT_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;
