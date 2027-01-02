/**
 * The shapes the `evaluations.*` tRPC door takes and answers with. Door
 * specific: nothing here is part of the callable capability's own vocabulary.
 */
import {
  askedScoreRangeOf,
  codeEvaluatorConfigSchema,
  decisionDraftQuestionsSchema,
  decisionDraftReasonsSchema,
  type DecisionQuestion,
  DECISION_QUESTIONS_MAX,
  type DecisionReasons,
  evaluatorEngineSchema,
  type EvaluatorJudgeResultType,
  evaluatorJudgeResultTypeSchema,
  evaluatorsSchema,
  isRetiredEvaluatorType,
} from "@langwatch/evaluator-contract";
import { INSTANT_EVAL_CLASSIFIER_LIMITS } from "@langwatch/instant-eval-judge-contract";
import type { Named } from "@langwatch/module";
import { Temporal } from "@langwatch/time";
import { checkPreconditionsSchema } from "@langwatch/trace-contract";
import { z } from "zod";

import { evaluationInputsPreviewSchema } from "./evaluation-inputs-preview.ts";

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

/**
 * What an evaluation was run over, offloaded inputs resolved; their preview when only the preview
 * was kept; null when none are stored.
 */
const evaluationInputsSchemaDefinition = z
  .union([evaluationInputsPreviewSchema, z.record(z.string(), z.unknown())])
  .nullable();
export interface EvaluationInputsSchema extends Named<typeof evaluationInputsSchemaDefinition> {}
export const evaluationInputsSchema: EvaluationInputsSchema = evaluationInputsSchemaDefinition;
export type EvaluationInputs = z.infer<typeof evaluationInputsSchema>;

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

/** Which evaluator a re-score names: a built-in id, a retired one or a project's own. */
const evaluationRunEvaluatorTypeSchemaDefinition = z.union([
  evaluatorsSchema.keyof(),
  z.string().refine((value) => value.startsWith("custom/") || isRetiredEvaluatorType(value)),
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
  /** The saved judge the settings come from, for the fields a moved check still needs. */
  evaluatorId: z.string().optional(),
  evaluatorVersion: z.number().int().optional(),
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
export const ONLINE_EVALUATION_TEST_MAX_TRACES = 50;

/** The longest window a test or a backtest reads, in days. */
export const ONLINE_EVALUATION_TEST_MAX_DAYS = 90;
const TEST_MAX_WINDOW_MS = ONLINE_EVALUATION_TEST_MAX_DAYS * 24 * 60 * 60 * 1000;

function windowMsOf({ from, to }: { from: string; to: string }): number {
  return (
    Temporal.Instant.from(to).epochMilliseconds - Temporal.Instant.from(from).epochMilliseconds
  );
}

/**
 * The window a member picks to test on: the last `days`, or from one instant to another. Absent,
 * a test reads the last 7 days, and a batch draft its schedule's latest closed window.
 */
const onlineEvaluationTestWindowSchemaDefinition = z.union([
  z.object({ days: z.number().int().min(1).max(ONLINE_EVALUATION_TEST_MAX_DAYS) }).strict(),
  z
    .object({ from: z.iso.datetime(), to: z.iso.datetime() })
    .strict()
    .refine(({ from, to }) => windowMsOf({ from, to }) > 0, {
      message: "The range must start before it ends.",
      path: ["to"],
    })
    .refine(({ from, to }) => windowMsOf({ from, to }) <= TEST_MAX_WINDOW_MS, {
      message: `The range must be ${ONLINE_EVALUATION_TEST_MAX_DAYS} days or shorter.`,
      path: ["from"],
    }),
]);
export type OnlineEvaluationTestWindow = z.infer<typeof onlineEvaluationTestWindowSchemaDefinition>;

/** The project's retention in days when it cut the window short; null when it did not. */
const cutToDaysSchema = z.number().int().positive().nullable();

/**
 * An unsaved online evaluation, as the editor holds it: the query (its aliased selections are
 * the variables) and the evaluator it would run. A batch draft reads its schedule's latest
 * closed window (ADR-261).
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
    /**
     * The saved evaluation's own mappings, null for its defaults: a query that selects no variable
     * is judged on them, as its online runs are (ADR-274). Absent, such a query is refused.
     */
    mappings: evaluationRunMappingsSchema.optional(),
    /** The saved version a code evaluator runs; absent, its latest. */
    evaluatorVersion: z.number().int().positive().nullable().optional(),
    /** The saved evaluator a judge under test edits or is, whose required fields it keeps. */
    evaluatorId: z.string().min(1).optional(),
    /**
     * The saved evaluator the draft edits or picked, whose corrected examples the judge under test
     * reads as its online runs do (ADR-283): at `label`, else the latest.
     */
    examplesOf: z
      .object({
        evaluatorId: z.string().min(1),
        label: z.string().min(1).max(64).optional(),
      })
      .strict()
      .optional(),
    /** The code as the member edited it, run in place of the saved version's. */
    code: codeEvaluatorConfigSchema.optional(),
    /** The conditions a match must also meet, as a live run checks them; never at batch level. */
    preconditions: checkPreconditionsSchema.optional(),
    /** At batch level, the schedule whose latest closed window a test reads; absent, a day. */
    schedule: z
      .object({
        cron: z.string().trim().min(1).max(200),
        timezone: z.string().min(1).max(100),
        windowDays: z.number().int().min(1).max(90).optional(),
      })
      .nullable()
      .optional(),
  })
  .strict();

const onlineEvaluationTestInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    draft: onlineEvaluationDraftSchemaDefinition,
    limit: z.number().int().min(1).max(ONLINE_EVALUATION_TEST_MAX_TRACES).default(5),
    window: onlineEvaluationTestWindowSchemaDefinition.optional(),
    /**
     * The previewed traces to judge, in place of the first `limit` matches. An id the query no
     * longer matches in the window is not judged and is left out of the answer.
     */
    traceIds: z.array(z.string().min(1)).min(1).max(ONLINE_EVALUATION_TEST_MAX_TRACES).optional(),
    /** At conversation level, the previewed traces' conversations, which the page pass reads. */
    conversationIds: z
      .array(z.string().min(1))
      .min(1)
      .max(ONLINE_EVALUATION_TEST_MAX_TRACES)
      .optional(),
    /** The saved evaluation being edited, whose stored verdicts each one is compared with. */
    monitorId: z.string().min(1).optional(),
  })
  .strict();
export interface OnlineEvaluationTestInputSchema extends Named<
  typeof onlineEvaluationTestInputSchemaDefinition
> {}
export const onlineEvaluationTestInputSchema: OnlineEvaluationTestInputSchema =
  onlineEvaluationTestInputSchemaDefinition;
export type OnlineEvaluationTestInput = z.infer<typeof onlineEvaluationTestInputSchema>;

/** The traces a test would run on, before any judge runs: the draft's query at its level. */
const onlineEvaluationTestPreviewInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    level: onlineEvaluationDraftSchemaDefinition.shape.level.default("trace"),
    query: onlineEvaluationDraftSchemaDefinition.shape.query,
    schedule: onlineEvaluationDraftSchemaDefinition.shape.schedule,
    preconditions: onlineEvaluationDraftSchemaDefinition.shape.preconditions,
    /** The draft's own mappings and evaluator, listed when the query selects no variable. */
    mapped: z
      .object({
        evaluatorType: z.string().min(1),
        mappings: evaluationRunMappingsSchema,
        /** The judge's model and max_tokens, which size how much of a trace it reads. */
        settings: z.record(z.string(), z.unknown()).optional(),
        /** The saved judge, sent with its prompt in the settings where the upgrade wrote it. */
        evaluatorId: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    limit: z.number().int().min(1).max(ONLINE_EVALUATION_TEST_MAX_TRACES).default(5),
    window: onlineEvaluationTestWindowSchemaDefinition.optional(),
  })
  .strict();
export interface OnlineEvaluationTestPreviewInputSchema extends Named<
  typeof onlineEvaluationTestPreviewInputSchemaDefinition
> {}
export const onlineEvaluationTestPreviewInputSchema: OnlineEvaluationTestPreviewInputSchema =
  onlineEvaluationTestPreviewInputSchemaDefinition;
export type OnlineEvaluationTestPreviewInput = z.infer<
  typeof onlineEvaluationTestPreviewInputSchema
>;

/** One matched trace and the variables the query selects for it. */
const onlineEvaluationTestPreviewTraceSchema = z.object({
  traceId: z.string(),
  /** At conversation level, the conversation the trace ends; a test of the trace names it. */
  conversationId: z.string().optional(),
  variables: z.record(z.string(), z.unknown()),
});
export type OnlineEvaluationTestPreviewTrace = z.infer<
  typeof onlineEvaluationTestPreviewTraceSchema
>;

const onlineEvaluationTestPreviewSchemaDefinition = z.object({
  /** The window the passes read, ISO 8601. */
  window: z.object({ from: z.string(), to: z.string() }),
  cutToDays: cutToDaysSchema,
  traces: z.array(onlineEvaluationTestPreviewTraceSchema),
  /** Whether the query matched more traces than the preview lists. */
  hasMore: z.boolean(),
  /** The matches the conditions were checked on, when others went unchecked and too few met. */
  checkedMatches: z.number().int().positive().optional(),
});
export interface OnlineEvaluationTestPreviewSchema extends Named<
  typeof onlineEvaluationTestPreviewSchemaDefinition
> {}
export const onlineEvaluationTestPreviewSchema: OnlineEvaluationTestPreviewSchema =
  onlineEvaluationTestPreviewSchemaDefinition;
export type OnlineEvaluationTestPreview = z.infer<typeof onlineEvaluationTestPreviewSchema>;

const judgedVerdictShape = {
  status: z.enum(["processed", "skipped", "error"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
};

/** The verdict the saved evaluation's current version stored for a trace, at its latest run. */
const onlineEvaluationStoredVerdictSchema = z.object(judgedVerdictShape);
export type OnlineEvaluationStoredVerdict = z.infer<typeof onlineEvaluationStoredVerdictSchema>;

/** One trace the draft ran on: its variables and the verdict, never reported. */
const onlineEvaluationTestTraceSchema = z.object({
  traceId: z.string(),
  /** At conversation level, the conversation the judged trace ends. */
  conversationId: z.string().optional(),
  variables: z.record(z.string(), z.unknown()),
  ...judgedVerdictShape,
  /** What the saved evaluation being edited stored for this trace; null when it judged none. */
  previous: onlineEvaluationStoredVerdictSchema.nullable().optional(),
  /** Whether the draft's verdict matches the stored one; null when either has no verdict. */
  agrees: z.boolean().nullable().optional(),
  details: z.string().nullable(),
  /** Why an error failed, as the code its cause has; absent where neither cause nor text names one. */
  failureCause: z.string().optional(),
  costUsd: z.number().nullable(),
  /** How long the judge took on this trace; absent where no call was made for it alone. */
  durationMs: z.number().nonnegative().optional(),
});
export type OnlineEvaluationTestTrace = z.infer<typeof onlineEvaluationTestTraceSchema>;

const onlineEvaluationTestResultSchemaDefinition = z.object({
  /** The window the passes read, ISO 8601. */
  window: z.object({ from: z.string(), to: z.string() }),
  traces: z.array(onlineEvaluationTestTraceSchema),
  /** Whether the query matched more traces than the test ran on. */
  hasMore: z.boolean(),
  /** The cost of the calls that answered in time; null for a member without `cost:view`. */
  totalCostUsd: z.number().nullable(),
  /** Whether a call still running at the deadline may write its cost row after this answer. */
  hasLateCosts: z.boolean(),
  /** The spent budget that skips the draft's online runs; a test runs past it. */
  budgetStop: z
    .object({
      name: z.string(),
      /** ISO 8601; null for a budget that never resets by itself. */
      resumesAt: z.string().nullable(),
    })
    .optional(),
});
export interface OnlineEvaluationTestResultSchema extends Named<
  typeof onlineEvaluationTestResultSchemaDefinition
> {}
export const onlineEvaluationTestResultSchema: OnlineEvaluationTestResultSchema =
  onlineEvaluationTestResultSchemaDefinition;
export type OnlineEvaluationTestResult = z.infer<typeof onlineEvaluationTestResultSchema>;

/** The most dataset rows one backtest of an unsaved online evaluation runs on. */
export const ONLINE_EVALUATION_BACKTEST_MAX_ROWS = 50;

/**
 * An unsaved online evaluation run on a dataset's first rows: a row has no trace, so each of the
 * draft's variables reads one column, and an optional column holds the expected answer.
 */
const onlineEvaluationBacktestInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    draft: onlineEvaluationDraftSchemaDefinition,
    datasetId: z.string().min(1),
    /** Each variable's column, by variable name. */
    columns: z.record(z.string().min(1), z.string().min(1)),
    /** The column each verdict is compared with; absent, nothing is compared. */
    expectedColumn: z.string().min(1).nullable().default(null),
    limit: z.number().int().min(1).max(ONLINE_EVALUATION_BACKTEST_MAX_ROWS).default(20),
  })
  .strict();
export interface OnlineEvaluationBacktestInputSchema extends Named<
  typeof onlineEvaluationBacktestInputSchemaDefinition
> {}
export const onlineEvaluationBacktestInputSchema: OnlineEvaluationBacktestInputSchema =
  onlineEvaluationBacktestInputSchemaDefinition;
export type OnlineEvaluationBacktestInput = z.input<typeof onlineEvaluationBacktestInputSchema>;

/** One dataset row the draft ran on: its variables, the verdict, and the expected answer. */
const verdictShape = onlineEvaluationTestTraceSchema.shape;
const onlineEvaluationBacktestRowSchema = z.object({
  rowId: z.string(),
  variables: verdictShape.variables,
  status: verdictShape.status,
  passed: verdictShape.passed,
  score: verdictShape.score,
  label: verdictShape.label,
  details: verdictShape.details,
  failureCause: verdictShape.failureCause,
  costUsd: verdictShape.costUsd,
  durationMs: verdictShape.durationMs,
  /** The expected column's text for this row; null when no column was picked or it is empty. */
  expected: z.string().nullable(),
  /** Whether the verdict matches the expected answer; null when nothing could be compared. */
  agrees: z.boolean().nullable(),
});
export type OnlineEvaluationBacktestRow = z.infer<typeof onlineEvaluationBacktestRowSchema>;

const onlineEvaluationBacktestResultSchemaDefinition = z.object({
  rows: z.array(onlineEvaluationBacktestRowSchema),
  /** How many rows the dataset holds. */
  rowCount: z.number().int().nonnegative(),
  /** How many verdicts matched the expected answer, out of those that could be compared. */
  agreement: z.object({
    matched: z.number().int().nonnegative(),
    compared: z.number().int().nonnegative(),
  }),
  /** The cost of the calls that answered in time; null for a member without `cost:view`. */
  totalCostUsd: z.number().nullable(),
  hasLateCosts: z.boolean(),
});
export interface OnlineEvaluationBacktestResultSchema extends Named<
  typeof onlineEvaluationBacktestResultSchemaDefinition
> {}
export const onlineEvaluationBacktestResultSchema: OnlineEvaluationBacktestResultSchema =
  onlineEvaluationBacktestResultSchemaDefinition;
export type OnlineEvaluationBacktestResult = z.infer<typeof onlineEvaluationBacktestResultSchema>;

/** An unsaved evaluator run on rows the member typed, edited or picked. */
const evaluatorTestInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    /** The evaluator alone: a row holds its variables, so there is no query to read. */
    draft: onlineEvaluationDraftSchemaDefinition.omit({
      level: true,
      query: true,
      mappings: true,
      schedule: true,
    }),
    rows: z
      .array(
        z
          .object({
            /** Names the row in the answer. */
            id: z.string().min(1).max(200),
            variables: z.record(z.string().min(1), z.unknown()),
            /** The answer the member expects; null or empty, the row is not compared. */
            expected: z.string().nullable().default(null),
            /** The trace the row was read from: an LLM judge also gets its files. */
            traceId: z.string().min(1).max(200).optional(),
            /** The text a changed variable had in that trace, whose files stay with it. */
            captured: z.record(z.string().min(1), z.string()).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(ONLINE_EVALUATION_BACKTEST_MAX_ROWS),
  })
  .strict();
export interface EvaluatorTestInputSchema extends Named<
  typeof evaluatorTestInputSchemaDefinition
> {}
export const evaluatorTestInputSchema: EvaluatorTestInputSchema =
  evaluatorTestInputSchemaDefinition;
export type EvaluatorTestInput = z.input<typeof evaluatorTestInputSchema>;

const evaluatorTestResultSchemaDefinition = onlineEvaluationBacktestResultSchemaDefinition.omit({
  rowCount: true,
});
export interface EvaluatorTestResultSchema extends Named<
  typeof evaluatorTestResultSchemaDefinition
> {}
export const evaluatorTestResultSchema: EvaluatorTestResultSchema =
  evaluatorTestResultSchemaDefinition;
export type EvaluatorTestResult = z.infer<typeof evaluatorTestResultSchema>;

/**
 * An unsaved online evaluation run on the latest traces (conversations, at conversation level)
 * its query matched in the window, or on the listed ones it names. Given the saved evaluation's
 * `monitorId`, each verdict is compared with the one that evaluation stored for the same trace.
 */
const onlineEvaluationTraceBacktestInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    draft: onlineEvaluationDraftSchemaDefinition,
    window: onlineEvaluationTestWindowSchemaDefinition.default({ days: 7 }),
    limit: z.number().int().min(1).max(ONLINE_EVALUATION_TEST_MAX_TRACES).default(20),
    /** The previewed traces to judge, in place of the latest `limit` matches, as a test names. */
    traceIds: onlineEvaluationTestInputSchemaDefinition.shape.traceIds,
    conversationIds: onlineEvaluationTestInputSchemaDefinition.shape.conversationIds,
    /** The saved evaluation being edited; null for a new one, and nothing is compared. */
    monitorId: z.string().min(1).nullable().default(null),
  })
  .strict();
export interface OnlineEvaluationTraceBacktestInputSchema extends Named<
  typeof onlineEvaluationTraceBacktestInputSchemaDefinition
> {}
export const onlineEvaluationTraceBacktestInputSchema: OnlineEvaluationTraceBacktestInputSchema =
  onlineEvaluationTraceBacktestInputSchemaDefinition;
export type OnlineEvaluationTraceBacktestInput = z.input<
  typeof onlineEvaluationTraceBacktestInputSchema
>;

/** One past trace the draft ran on, and the saved evaluation's verdict on it, if any. */
const onlineEvaluationTraceBacktestRowSchema = z.object({
  ...onlineEvaluationTestTraceSchema.shape,
  /** Null when the evaluation is new or its current version never judged this trace. */
  previous: onlineEvaluationStoredVerdictSchema.nullable(),
  /** Whether the draft's verdict matches the stored one; null when either has no verdict. */
  agrees: z.boolean().nullable(),
});
export type OnlineEvaluationTraceBacktestRow = z.infer<
  typeof onlineEvaluationTraceBacktestRowSchema
>;

const onlineEvaluationTraceBacktestResultSchemaDefinition = z.object({
  /** The window the passes read, ISO 8601. */
  window: z.object({ from: z.string(), to: z.string() }),
  rows: z.array(onlineEvaluationTraceBacktestRowSchema),
  /** Whether the query matched more traces in the window than the backtest ran on. */
  hasMore: z.boolean(),
  /** How many draft verdicts matched the stored ones, out of those that could be compared. */
  agreement: z.object({
    matched: z.number().int().nonnegative(),
    compared: z.number().int().nonnegative(),
  }),
  /** The cost of the calls that answered in time; null for a member without `cost:view`. */
  totalCostUsd: z.number().nullable(),
  hasLateCosts: z.boolean(),
});
export interface OnlineEvaluationTraceBacktestResultSchema extends Named<
  typeof onlineEvaluationTraceBacktestResultSchemaDefinition
> {}
export const onlineEvaluationTraceBacktestResultSchema: OnlineEvaluationTraceBacktestResultSchema =
  onlineEvaluationTraceBacktestResultSchemaDefinition;
export type OnlineEvaluationTraceBacktestResult = z.infer<
  typeof onlineEvaluationTraceBacktestResultSchema
>;
/**
 * How long the editor waits after the last valid edit before it asks for an estimate. Parsing
 * runs on every keystroke; a count runs only once the query has been still this long (ADR-243).
 */
export const ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS = 800;

/** The engines a draft is priced as: the evaluator engine kinds, and PII detection on its model. */
export const ONLINE_EVALUATION_ESTIMATE_ENGINES = [
  "llm_judge",
  "decision",
  "agent",
  "code",
  "query",
  "specialised",
  "pii",
] as const;

/** The most questions one decision call asks: the verdict, the extra questions and a reason. */
export const DECISION_ASKS_MAX = DECISION_QUESTIONS_MAX + 2;

/**
 * The verdict's answers as a draft holds them: up to as many as the judge asks, and unlike a
 * saved one's, a name may still be blank.
 */
const estimateCategoriesSchema = z
  .array(
    z
      .object({ name: z.string().max(10_000), description: z.string().max(10_000).optional() })
      .strict(),
  )
  .max(INSTANT_EVAL_CLASSIFIER_LIMITS.maxCategoryOptions);
/** The verdict's scale; a run fills in a bound left out and asks a wide one as ten levels. */
const estimateRangeSchema = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .strict();

/** The engine a draft is priced as. */
const onlineEvaluationEstimateEngineSchemaDefinition = z
  .object({
    kind: z.enum(ONLINE_EVALUATION_ESTIMATE_ENGINES),
    /** The judge's model; a decision engine prices at the hosted Instant Evals rate. */
    model: z.string().min(1).max(200).optional(),
    /** The judge's prompt, counted into every call. */
    prompt: z.string().max(100_000).optional(),
    questions: z
      .number()
      .int()
      .min(1)
      .max(DECISION_ASKS_MAX)
      .optional()
      .describe(
        "How many questions a Decision model asks: the verdict, its extra questions and a reason. One that extraQuestions and reasons do not name is priced with the prompt as its text.",
      ),
    resultType: evaluatorJudgeResultTypeSchema
      .optional()
      .describe("What a Decision model's verdict question answers; absent, pass or fail."),
    range: estimateRangeSchema
      .optional()
      .describe("A score verdict's lowest and highest score; unset, a bound reads as 0 or 1."),
    categories: estimateCategoriesSchema.optional().describe("A category verdict's answers."),
    extraQuestions: decisionDraftQuestionsSchema
      .optional()
      .describe("The questions a Decision model asks beside its verdict, each in its own words."),
    reasons: decisionDraftReasonsSchema
      .optional()
      .describe("The reasons a Decision model picks from when the check fails."),
    examplesBytes: z
      .number()
      .int()
      .min(0)
      .max(10_000_000)
      .optional()
      .describe(
        "The size in bytes of the corrected examples the judge reads before each result; it adds to every call's cost.",
      ),
  })
  .strict()
  .refine(
    ({ questions, extraQuestions, reasons }) =>
      questions === undefined ||
      (extraQuestions === undefined && reasons === undefined) ||
      questions === 1 + (extraQuestions?.length ?? 0) + (reasons ? 1 : 0),
    {
      path: ["questions"],
      message: "Count the verdict, each of extraQuestions and the reasons, or leave this out.",
    },
  );
export interface OnlineEvaluationEstimateEngineSchema extends Named<
  typeof onlineEvaluationEstimateEngineSchemaDefinition
> {}
export const onlineEvaluationEstimateEngineSchema: OnlineEvaluationEstimateEngineSchema =
  onlineEvaluationEstimateEngineSchemaDefinition;
export type OnlineEvaluationEstimateEngine = z.infer<typeof onlineEvaluationEstimateEngineSchema>;

type EstimateAsks = Pick<
  OnlineEvaluationEstimateEngine,
  "questions" | "resultType" | "range" | "categories" | "extraQuestions" | "reasons"
>;

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The answers a judge's settings list, with any entry that names none left out. */
function categoriesOf(value: unknown): NonNullable<EstimateAsks["categories"]> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const { name, description } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== "string") return [];
    return [{ name, ...(typeof description === "string" ? { description } : {}) }];
  });
}

/** A stored score question past ten levels is asked on ten, so its price is asked for on ten. */
function askedQuestionOf(question: DecisionQuestion): DecisionQuestion {
  if (question.kind !== "score") return question;
  return { ...question, range: askedScoreRangeOf(question.range) };
}

/**
 * What a decision model judge asks, as its estimate names it, so a call is priced from the same
 * questions it sends (ADR-243). The editor, a backfill and the defaults read build it here.
 */
export function onlineEvaluationEstimateAsksOf({
  engine: { resultType, questions = [], reasons },
  settings,
}: {
  engine: Readonly<{
    resultType: EvaluatorJudgeResultType;
    questions?: readonly DecisionQuestion[] | undefined;
    reasons?: DecisionReasons | undefined;
  }>;
  /** The judge's settings: a score's `min` and `max`, a category's `categories`. */
  settings: Readonly<Record<string, unknown>> | null | undefined;
}): EstimateAsks {
  const { min, max, categories } = settings ?? {};
  const range = { ...(isNumber(min) ? { min } : {}), ...(isNumber(max) ? { max } : {}) };
  return {
    questions: 1 + questions.length + (reasons ? 1 : 0),
    resultType,
    ...(resultType === "score" && Object.keys(range).length > 0 ? { range } : {}),
    ...(resultType === "category" ? { categories: categoriesOf(categories) } : {}),
    ...(questions.length > 0 ? { extraQuestions: questions.map(askedQuestionOf) } : {}),
    ...(reasons ? { reasons: reasons.options } : {}),
  };
}

/** A draft online evaluation the cost strip estimates: its query, level, sample and engine. */
const onlineEvaluationEstimateInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    level: z.enum(["trace", "conversation", "batch"]),
    query: z.string().trim().min(1).max(20_000),
    /** The conditions a match must also meet, as a live run checks them; never at batch level. */
    preconditions: checkPreconditionsSchema.optional(),
    /** The share of matches judged, 0 to 1; absent judges every match. */
    sample: z.number().min(0).max(1).optional(),
    engine: onlineEvaluationEstimateEngineSchema,
  })
  .strict();
export interface OnlineEvaluationEstimateInputSchema extends Named<
  typeof onlineEvaluationEstimateInputSchemaDefinition
> {}
export const onlineEvaluationEstimateInputSchema: OnlineEvaluationEstimateInputSchema =
  onlineEvaluationEstimateInputSchemaDefinition;
export type OnlineEvaluationEstimateInput = z.infer<typeof onlineEvaluationEstimateInputSchema>;

/** A daily figure; `isAtLeast` when a bounded count stopped before the end. */
const estimateDailySchema = z
  .object({ perDay: z.number().min(0), isAtLeast: z.boolean() })
  .strict();

/** One reason a draft cannot be estimated, on the field that carries it. */
const estimateIssueSchema = z
  .object({
    field: z.string(),
    code: z.string(),
    message: z.string(),
    at: z.object({ line: z.number(), column: z.number() }).strict().optional(),
  })
  .strict();

/** Matched, calls and cost a day for a draft, or the issues that keep it from being counted. */
const onlineEvaluationEstimateSchemaDefinition = z.discriminatedUnion("valid", [
  z
    .object({
      valid: z.literal(true),
      /** The window counted: 7 days, or 1 when the project sends over 100,000 traces a day. */
      window: z.object({ days: z.literal([1, 7]), start: z.string(), end: z.string() }).strict(),
      traces: estimateDailySchema,
      matched: estimateDailySchema,
      /** What matched counts; optional so a client reads a server that does not send it. */
      matchedUnit: z
        .enum(["trace", "conversation"])
        .optional()
        .describe("What matched counts: traces, or conversations."),
      calls: estimateDailySchema,
      /** Null when nothing prices the engine: an agent, a specialised evaluator, unknown model. */
      costPerCallUsd: z.number().min(0).nullable(),
      costPerDayUsd: z.number().min(0).nullable(),
      pricing: z
        .object({
          /** Closed: a published client refuses a value it does not know; `detail` tells more. */
          basis: z.enum(["model_rate", "decision_rate", "no_model_call", "unpriced"]),
          detail: z
            .enum(["routed_judge_price", "own_model", "own_unavailable", "hosted_off"])
            .optional()
            .describe(
              "What the basis leaves out. routed_judge_price: a decision_rate that is the expected charge of a routed call. own_model: unpriced because the organization's own Decision model is billed by its provider. own_unavailable: unpriced because that model can't run, its provider being off, missing or without a key. hosted_off: unpriced because LangWatch's hosted models are off for the organization, so a run is skipped.",
            ),
          /** Input tokens one call sends, as priced; null when no model is called. */
          tokensPerCall: z.number().int().min(0).nullable(),
          /** Measured from sampled matches, or the default size when none could be read. */
          sizedFrom: z.enum(["sample", "default"]).nullable(),
        })
        .strict(),
      /** When the count was taken; earlier than now when it came from the 5 minute cache. */
      countedAt: z.string(),
      isCached: z.boolean(),
    })
    .strict(),
  z.object({ valid: z.literal(false), issues: z.array(estimateIssueSchema).min(1) }).strict(),
]);
export interface OnlineEvaluationEstimateSchema extends Named<
  typeof onlineEvaluationEstimateSchemaDefinition
> {}
export const onlineEvaluationEstimateSchema: OnlineEvaluationEstimateSchema =
  onlineEvaluationEstimateSchemaDefinition;
export type OnlineEvaluationEstimate = z.infer<typeof onlineEvaluationEstimateSchema>;
