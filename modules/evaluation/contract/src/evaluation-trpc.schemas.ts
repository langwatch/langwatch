/**
 * The shapes the `evaluations.*` tRPC door takes and answers with. Door
 * specific: nothing here is part of the callable capability's own vocabulary.
 */
import { evaluatorEngineSchema, evaluatorsSchema } from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Every procedure here answers about one project. */
const evaluationProjectScopeSchemaDefinition = z.object({ projectId: z.string() });
export interface EvaluationProjectScopeSchema extends Named<
  typeof evaluationProjectScopeSchemaDefinition
> {}
export const evaluationProjectScopeSchema: EvaluationProjectScopeSchema =
  evaluationProjectScopeSchemaDefinition;
export type EvaluationProjectScope = z.infer<typeof evaluationProjectScopeSchema>;

/** One evaluation in a project, whose inputs the trace drawer's evaluation card expands. */
const evaluationInputsInputSchemaDefinition = z.object({
  projectId: z.string(),
  evaluationId: z.string(),
  /** On an aggregate, the member the drawer is on, which holds the evaluation. */
  tenantId: z.string().min(1).optional(),
});
export interface EvaluationInputsInputSchema extends Named<
  typeof evaluationInputsInputSchemaDefinition
> {}
export const evaluationInputsInputSchema: EvaluationInputsInputSchema =
  evaluationInputsInputSchemaDefinition;

/** What an evaluation was run over, offloaded inputs resolved; null when none are stored. */
const evaluationInputsSchemaDefinition = z.record(z.string(), z.unknown()).nullable();
export interface EvaluationInputsSchema extends Named<typeof evaluationInputsSchemaDefinition> {}
export const evaluationInputsSchema: EvaluationInputsSchema = evaluationInputsSchemaDefinition;

/**
 * A run's field mappings, with no vocabulary attached: which sources a mapping
 * may name is the trace-mapping registry's answer, and that registry is a
 * browser module a server package may not value-import.
 */
const evaluationRunMappingsSchemaDefinition = z
  .looseObject({
    mapping: z.record(z.string(), z.unknown()).default({}),
    expansions: z.array(z.string()).default([]),
  })
  .nullable();
export interface EvaluationRunMappingsSchema extends Named<
  typeof evaluationRunMappingsSchemaDefinition
> {}
export const evaluationRunMappingsSchema: EvaluationRunMappingsSchema =
  evaluationRunMappingsSchemaDefinition;
export type EvaluationRunMappings = z.infer<typeof evaluationRunMappingsSchema>;

/** Which evaluator a re-score names: a built-in id, or a project's own. */
const evaluationRunEvaluatorTypeSchemaDefinition = z.union([
  evaluatorsSchema.keyof(),
  z.string().refine((value) => value.startsWith("custom/")),
]);
export interface EvaluationRunEvaluatorTypeSchema extends Named<
  typeof evaluationRunEvaluatorTypeSchemaDefinition
> {}
export const evaluationRunEvaluatorTypeSchema: EvaluationRunEvaluatorTypeSchema =
  evaluationRunEvaluatorTypeSchemaDefinition;

const runTraceEvaluationInputSchemaDefinition = z.object({
  projectId: z.string(),
  evaluatorType: evaluationRunEvaluatorTypeSchema,
  traceId: z.string(),
  settings: z.looseObject({}),
  mappings: evaluationRunMappingsSchema,
});
export interface RunTraceEvaluationInputSchema extends Named<
  typeof runTraceEvaluationInputSchemaDefinition
> {}
export const runTraceEvaluationInputSchema: RunTraceEvaluationInputSchema =
  runTraceEvaluationInputSchemaDefinition;
export type RunTraceEvaluationInput = z.infer<typeof runTraceEvaluationInputSchema>;

const warmupEvaluatorsInputSchemaDefinition = z.object({
  projectId: z.string(),
  count: z.number().min(1).max(24).default(5),
});
export interface WarmupEvaluatorsInputSchema extends Named<
  typeof warmupEvaluatorsInputSchemaDefinition
> {}
export const warmupEvaluatorsInputSchema: WarmupEvaluatorsInputSchema =
  warmupEvaluatorsInputSchemaDefinition;
export type WarmupEvaluatorsInput = z.infer<typeof warmupEvaluatorsInputSchema>;

/**
 * One workflow-backed evaluator a project published, as the picker and the
 * evaluate doors read it. Loose: the row carries more than either reads, and
 * narrowing it here would drop fields the browser already renders.
 */
const customEvaluatorSchemaDefinition = z.looseObject({
  id: z.string(),
  name: z.string(),
  versions: z.array(z.looseObject({})),
});
export interface CustomEvaluatorSchema extends Named<typeof customEvaluatorSchemaDefinition> {}
export const customEvaluatorSchema: CustomEvaluatorSchema = customEvaluatorSchemaDefinition;
export type CustomEvaluator = z.infer<typeof customEvaluatorSchema>;

/** The most traces one test of an unsaved online evaluation runs on (ADR-244). */
export const ONLINE_EVALUATION_TEST_MAX_TRACES = 10;

/**
 * An unsaved online evaluation, as the editor holds it: the query (its aliased selections are
 * the variables) and the evaluator it would run. The test runs trace level only.
 */
const onlineEvaluationDraftSchemaDefinition = z
  .object({
    level: z.enum(["trace", "thread", "conversation", "batch"]),
    query: z.string().trim().min(1).max(20_000),
    /** A built-in evaluator type, `custom/<workflowId>` or `code/<evaluatorId>`. */
    evaluatorType: z.string().min(1),
    settings: z.record(z.string(), z.unknown()).default({}),
    /** The engine the run is handed, as an online run hands the resolved version's (ADR-238). */
    engine: evaluatorEngineSchema.nullable().default(null),
    workflowId: z.string().nullable().optional(),
    /** The saved version a code evaluator runs; absent, its latest. */
    evaluatorVersion: z.number().int().positive().nullable().optional(),
  })
  .strict();

const onlineEvaluationTestInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    draft: onlineEvaluationDraftSchemaDefinition,
    limit: z.number().int().min(1).max(ONLINE_EVALUATION_TEST_MAX_TRACES).default(5),
  })
  .strict();
export interface OnlineEvaluationTestInputSchema extends Named<
  typeof onlineEvaluationTestInputSchemaDefinition
> {}
export const onlineEvaluationTestInputSchema: OnlineEvaluationTestInputSchema =
  onlineEvaluationTestInputSchemaDefinition;
export type OnlineEvaluationTestInput = z.infer<typeof onlineEvaluationTestInputSchema>;

/** One trace the draft ran on: its variables and the verdict, never reported. */
const onlineEvaluationTestTraceSchema = z.object({
  traceId: z.string(),
  variables: z.record(z.string(), z.unknown()),
  status: z.enum(["processed", "skipped", "error"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
  details: z.string().nullable(),
  costUsd: z.number().nullable(),
});
export type OnlineEvaluationTestTrace = z.infer<typeof onlineEvaluationTestTraceSchema>;

const onlineEvaluationTestResultSchemaDefinition = z.object({
  /** The window the passes read, ISO 8601. */
  window: z.object({ from: z.string(), to: z.string() }),
  traces: z.array(onlineEvaluationTestTraceSchema),
  /** Whether the query matched more traces than the test ran on. */
  hasMore: z.boolean(),
  totalCostUsd: z.number(),
});
export interface OnlineEvaluationTestResultSchema extends Named<
  typeof onlineEvaluationTestResultSchemaDefinition
> {}
export const onlineEvaluationTestResultSchema: OnlineEvaluationTestResultSchema =
  onlineEvaluationTestResultSchemaDefinition;
export type OnlineEvaluationTestResult = z.infer<typeof onlineEvaluationTestResultSchema>;
