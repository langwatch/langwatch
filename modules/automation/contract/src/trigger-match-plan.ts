/**
 * The stored shape of a trigger's match plan: subjects, shapes, where a condition runs, the
 * evaluation-row columns and operators, and the plan schema itself.
 * Spec: specs/trigger-query.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

export const TRIGGER_MATCH_PLAN_VERSION = 1 as const;

/** Actions stored outside the TriggerAction enum; their plans name them in `requires` (ADR-264). */
export const TRIGGER_PLAN_REQUIRED_ACTIONS = ["ASK_LANGY"] as const;
export type TriggerPlanRequiredAction = (typeof TRIGGER_PLAN_REQUIRED_ACTIONS)[number];

/** The views a trigger statement may read. */
export const TRIGGER_QUERY_SUBJECTS = ["traces", "evaluations"] as const;
export const triggerQuerySubjectSchema = z.enum(TRIGGER_QUERY_SUBJECTS);
export type TriggerQuerySubject = z.infer<typeof triggerQuerySubjectSchema>;

/** Rows fire once per row; a value fires when it crosses a line. */
export const TRIGGER_QUERY_SHAPES = ["rows", "value"] as const;
export const triggerQueryShapeSchema = z.enum(TRIGGER_QUERY_SHAPES);
export type TriggerQueryShape = z.infer<typeof triggerQueryShapeSchema>;

/**
 * Where a condition is checked: on the settled trace in memory, on the evaluation event itself,
 * by a ClickHouse pass over queued ids (the micro-batch), or as the value statement's window.
 */
export const TRIGGER_CONDITION_RUNS_ON = [
  "settled_trace",
  "evaluation_event",
  "microbatch",
  "window",
] as const;
export const triggerConditionRunsOnSchema = z.enum(TRIGGER_CONDITION_RUNS_ON);
export type TriggerConditionRunsOn = z.infer<typeof triggerConditionRunsOnSchema>;

/** Evaluation columns a condition on the evaluation event may compare against a literal. */
export const TRIGGER_EVALUATION_ROW_COLUMNS = [
  "EvaluatorId",
  "EvaluatorName",
  "EvaluatorType",
  "EvaluatorVersion",
  "Status",
  "Passed",
  "Score",
  "Label",
  "Reason",
  "Origin",
  "IsGuardrail",
  "CostUsd",
  "ConversationId",
] as const;
export const triggerEvaluationRowColumnSchema = z.enum(TRIGGER_EVALUATION_ROW_COLUMNS);
export type TriggerEvaluationRowColumn = z.infer<typeof triggerEvaluationRowColumnSchema>;

export const TRIGGER_ROW_OPERATORS = [
  "equals",
  "notEquals",
  "less",
  "greater",
  "lessOrEquals",
  "greaterOrEquals",
  "in",
  "notIn",
] as const;
export const triggerRowOperatorSchema = z.enum(TRIGGER_ROW_OPERATORS);
export type TriggerRowOperator = z.infer<typeof triggerRowOperatorSchema>;

const literalSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** `column <operator> value` on the evaluation event; a list for `in` and `notIn`. */
const triggerEvaluationRowConditionSchemaDefinition = z
  .object({
    column: triggerEvaluationRowColumnSchema,
    operator: triggerRowOperatorSchema,
    value: z.union([literalSchema, z.array(literalSchema)]),
  })
  .strict();
export interface TriggerEvaluationRowConditionSchema extends Named<
  typeof triggerEvaluationRowConditionSchemaDefinition
> {}
export const triggerEvaluationRowConditionSchema: TriggerEvaluationRowConditionSchema =
  triggerEvaluationRowConditionSchemaDefinition;
export type TriggerEvaluationRowCondition = z.infer<typeof triggerEvaluationRowConditionSchema>;

/**
 * Added by the compiler to every evaluations statement and never removable: only online results
 * and guardrail results fire, so backfill and audit results never do.
 */
export const TRIGGER_EVALUATION_ORIGIN_GUARD = "(Origin = 'online' OR IsGuardrail = 1)";

const triggerMatchConditionSchemaDefinition = z
  .object({
    text: z.string(),
    kind: z.string(),
    runsOn: triggerConditionRunsOnSchema,
    /** The condition in the trace filter language; null when it is not checked on the trace. */
    filter: z.string().nullable(),
    /** The condition on the evaluation event; null when it is not checked there. */
    evaluationRow: z.array(triggerEvaluationRowConditionSchema).nullable(),
    /** True for a condition the compiler added, which the author cannot remove. */
    added: z.boolean(),
  })
  .strict();
export type TriggerMatchCondition = z.infer<typeof triggerMatchConditionSchemaDefinition>;

/** The column a value statement fires on, and the one that counts the results it is made of. */
export const TRIGGER_VALUE_COLUMN = "value";
export const TRIGGER_VALUE_COUNT_COLUMN = "n";

/** What a value statement returns: one value, or one per group of its GROUP BY. */
const triggerValueOutputSchemaDefinition = z
  .object({
    /** The result columns whose values name one group; empty for one value over everything. */
    groupBy: z.array(z.string()),
    /** Whether the statement returns `n`, so a value made of too few results never fires. */
    counts: z.boolean(),
  })
  .strict();
export interface TriggerValueOutputSchema extends Named<
  typeof triggerValueOutputSchemaDefinition
> {}
export const triggerValueOutputSchema: TriggerValueOutputSchema =
  triggerValueOutputSchemaDefinition;
export type TriggerValueOutput = z.infer<typeof triggerValueOutputSchema>;

const triggerMatchPlanSchemaDefinition = z
  .object({
    version: z.literal(TRIGGER_MATCH_PLAN_VERSION),
    subject: triggerQuerySubjectSchema,
    shape: triggerQueryShapeSchema,
    conditions: z.array(triggerMatchConditionSchemaDefinition),
    /** Every settled-trace condition ANDed, in the trace filter language; null when none. */
    traceFilter: z.string().nullable(),
    /** Every evaluation-event condition, the origin guard included; empty on `traces`. */
    evaluationRow: z.array(triggerEvaluationRowConditionSchema),
    /** Whether a condition can only be checked in ClickHouse. */
    needsClickHouse: z.boolean(),
    /** Whether the statement binds the dashboard period parameters as its window. */
    usesPeriod: z.boolean(),
    /** A value statement's output; null or absent for rows. */
    value: triggerValueOutputSchema.nullable().optional(),
    /** Actions a release must know to match by this plan; an older strict schema refuses it. */
    requires: z.array(z.enum(TRIGGER_PLAN_REQUIRED_ACTIONS)).optional(),
  })
  .strict();
export interface TriggerMatchPlanSchema extends Named<typeof triggerMatchPlanSchemaDefinition> {}
export const triggerMatchPlanSchema: TriggerMatchPlanSchema = triggerMatchPlanSchemaDefinition;
export type TriggerMatchPlan = z.infer<typeof triggerMatchPlanSchema>;

/** The statement as stored: one LangWatchQL SELECT with no LIMIT. */
export const triggerQueryStatementSchema = z.string().trim().min(1).max(20_000);

/** Why a described statement cannot be a trigger. */
export type TriggerQueryRefusal =
  | Readonly<{ reason: "view"; view: string }>
  | Readonly<{ reason: "shape" }>
  | Readonly<{ reason: "limit" }>
  | Readonly<{ reason: "window" }>
  | Readonly<{ reason: "period" }>
  | Readonly<{ reason: "having" }>
  | Readonly<{ reason: "group" }>;

export type TriggerMatchPlanResult =
  | Readonly<{ ok: true; plan: TriggerMatchPlan }>
  | Readonly<{ ok: false; refusal: TriggerQueryRefusal }>;
