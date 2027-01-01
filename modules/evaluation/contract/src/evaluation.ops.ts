import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Online evaluator runs scheduled in `[since, until)`, epoch milliseconds, per project; the
 *  projects are one organization's, any number of them. */
const evaluatorOutcomeCountQuerySchemaDefinition = z.object({
  projectIds: z.array(z.string().min(1)),
  since: z.number().int(),
  until: z.number().int(),
});
export interface EvaluatorOutcomeCountQuerySchema extends Named<
  typeof evaluatorOutcomeCountQuerySchemaDefinition
> {}
export const evaluatorOutcomeCountQuerySchema: EvaluatorOutcomeCountQuerySchema =
  evaluatorOutcomeCountQuerySchemaDefinition;
export type EvaluatorOutcomeCountQuery = z.infer<typeof evaluatorOutcomeCountQuerySchema>;

/** When a project's newest run in the asked range was scheduled, epoch milliseconds. */
export type ProjectLastEvaluation = Readonly<{ projectId: string; lastEvaluationAt: number }>;

const evaluatorErrorCodeCountSchemaDefinition = z.object({
  code: z.string(),
  count: z.number().int().nonnegative(),
});
export interface EvaluatorErrorCodeCountSchema extends Named<
  typeof evaluatorErrorCodeCountSchemaDefinition
> {}
export const evaluatorErrorCodeCountSchema: EvaluatorErrorCodeCountSchema =
  evaluatorErrorCodeCountSchemaDefinition;
export type EvaluatorErrorCodeCount = z.infer<typeof evaluatorErrorCodeCountSchema>;

/** One evaluator's runs in a project: counts and error codes only, never a message. */
const evaluatorOutcomeCountSchemaDefinition = z.object({
  projectId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  runs: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errorsByCode: z.array(evaluatorErrorCodeCountSchema),
  lastErrorAt: z.number().int().nullable(),
});
export interface EvaluatorOutcomeCountSchema extends Named<
  typeof evaluatorOutcomeCountSchemaDefinition
> {}
export const evaluatorOutcomeCountSchema: EvaluatorOutcomeCountSchema =
  evaluatorOutcomeCountSchemaDefinition;
export type EvaluatorOutcomeCount = z.infer<typeof evaluatorOutcomeCountSchema>;

/** The most evaluator types one platform usage count answers, busiest first. */
export const EVALUATOR_TYPE_USAGE_MAX_TYPES = 500;

/** Every tenant's evaluator runs scheduled in `[since, until)`, epoch milliseconds. */
const evaluatorTypeUsageQuerySchemaDefinition = z.object({
  since: z.number().int(),
  until: z.number().int(),
});
export interface EvaluatorTypeUsageQuerySchema extends Named<
  typeof evaluatorTypeUsageQuerySchemaDefinition
> {}
export const evaluatorTypeUsageQuerySchema: EvaluatorTypeUsageQuerySchema =
  evaluatorTypeUsageQuerySchemaDefinition;
export type EvaluatorTypeUsageQuery = z.infer<typeof evaluatorTypeUsageQuerySchema>;

/** One evaluator type's runs across the platform: distinct projects, counts and codes only. */
const evaluatorTypeUsageSchemaDefinition = z.object({
  evaluatorType: z.string(),
  projects: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errorsByCode: z.array(evaluatorErrorCodeCountSchema),
});
export interface EvaluatorTypeUsageSchema extends Named<
  typeof evaluatorTypeUsageSchemaDefinition
> {}
export const evaluatorTypeUsageSchema: EvaluatorTypeUsageSchema =
  evaluatorTypeUsageSchemaDefinition;
export type EvaluatorTypeUsage = z.infer<typeof evaluatorTypeUsageSchema>;

/** One evaluator type's runs across the platform, split by whether they carry its version. */
const evaluatorVersionCoverageSchemaDefinition = z.object({
  evaluatorType: z.string(),
  runs: z.number().int().nonnegative(),
  /** Runs whose latest revision names the evaluator version that judged them. */
  versionedRuns: z.number().int().nonnegative(),
  unversionedRuns: z.number().int().nonnegative(),
  evaluators: z.number().int().nonnegative(),
  /** Evaluators with at least one versioned run in the range. */
  versionedEvaluators: z.number().int().nonnegative(),
  /** Evaluators with versioned and unversioned runs in the same range. */
  mixedEvaluators: z.number().int().nonnegative(),
});
export interface EvaluatorVersionCoverageSchema extends Named<
  typeof evaluatorVersionCoverageSchemaDefinition
> {}
export const evaluatorVersionCoverageSchema: EvaluatorVersionCoverageSchema =
  evaluatorVersionCoverageSchemaDefinition;
export type EvaluatorVersionCoverage = z.infer<typeof evaluatorVersionCoverageSchema>;

/** Every type's coverage, busiest first; servers that could not be read are counted apart. */
export type EvaluatorVersionCoverageCount = {
  types: EvaluatorVersionCoverage[];
  /** ClickHouse servers whose runs could not be read; their runs are missing from `types`. */
  unreadServers: number;
};

/** Runs of one kind the judge answered or failed, the failed ones, and the ones it skipped. */
export type EvaluationRunTally = {
  readonly runs: number;
  readonly errors: number;
  /** Beside `runs`, not part of it. */
  readonly skipped: number;
};

/**
 * What the usage report counts (ADR-156 section 10): online runs answered, failed or skipped,
 * per evaluator engine, with `other` for a customer's own workflow.
 * @see modules/ops/specs/usage-report-online-evaluations.feature
 */
export type EvaluationUsageCount = EvaluationRunTally & {
  readonly byEngine: Readonly<Record<string, EvaluationRunTally>>;
};

/** The most projects one per-project count of an evaluator type answers, busiest first. */
export const EVALUATOR_PROJECT_USAGE_MAX_PROJECTS = 2000;

/** The most evaluators one project's row names; the runs count every one. */
export const EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS = 20;

/** One evaluator type's runs scheduled in `[since, until)`, epoch milliseconds, per project. */
const evaluatorProjectUsageQuerySchemaDefinition = z.object({
  evaluatorType: z.string().min(1),
  since: z.number().int(),
  until: z.number().int(),
});
export interface EvaluatorProjectUsageQuerySchema extends Named<
  typeof evaluatorProjectUsageQuerySchemaDefinition
> {}
export const evaluatorProjectUsageQuerySchema: EvaluatorProjectUsageQuerySchema =
  evaluatorProjectUsageQuerySchemaDefinition;
export type EvaluatorProjectUsageQuery = z.infer<typeof evaluatorProjectUsageQuerySchema>;

/** One project's runs of one evaluator type: counts, ids and the last run time only. */
const evaluatorProjectUsageSchemaDefinition = z.object({
  projectId: z.string(),
  runs: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  lastRunAt: z.number().int(),
  /** The evaluators behind the runs (a monitor id, for online evaluations), at most 20. */
  evaluators: z.array(z.object({ evaluatorId: z.string(), guardrail: z.boolean() })),
});
export interface EvaluatorProjectUsageSchema extends Named<
  typeof evaluatorProjectUsageSchemaDefinition
> {}
export const evaluatorProjectUsageSchema: EvaluatorProjectUsageSchema =
  evaluatorProjectUsageSchemaDefinition;
export type EvaluatorProjectUsage = z.infer<typeof evaluatorProjectUsageSchema>;

/** The projects that ran one evaluator type; `truncated` when more ran than the cap answers. */
const evaluatorProjectUsageListSchemaDefinition = z.object({
  projects: z.array(evaluatorProjectUsageSchemaDefinition),
  truncated: z.boolean(),
});
export interface EvaluatorProjectUsageListSchema extends Named<
  typeof evaluatorProjectUsageListSchemaDefinition
> {}
export const evaluatorProjectUsageListSchema: EvaluatorProjectUsageListSchema =
  evaluatorProjectUsageListSchemaDefinition;
export type EvaluatorProjectUsageList = z.infer<typeof evaluatorProjectUsageListSchema>;
