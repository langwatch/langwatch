import {
  serializedHandledErrorSchema as canonicalSerializedHandledErrorSchema,
  type SerializedHandledError,
} from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { z } from "zod";

export type { SerializedHandledError };

const jsonRecordSchema = z.record(z.string(), z.unknown());

const experimentRunWorkflowVersionSchemaDefinition = z
  .object({
    id: z.string(),
    version: z.string(),
    commitMessage: z.string(),
    author: z.object({ name: z.string().nullable(), image: z.string().nullable() }).nullable(),
  })
  .strict();
export interface ExperimentRunWorkflowVersionSchema extends Named<
  typeof experimentRunWorkflowVersionSchemaDefinition
> {}
export const experimentRunWorkflowVersionSchema: ExperimentRunWorkflowVersionSchema =
  experimentRunWorkflowVersionSchemaDefinition;
export type ExperimentRunWorkflowVersion = z.infer<typeof experimentRunWorkflowVersionSchema>;

const experimentRunEvaluationSummarySchemaDefinition = z
  .object({
    name: z.string(),
    averageScore: z.number().nullable(),
    averagePassed: z.number().optional(),
    /**
     * Pass/fail verdicts, each (item, target, repeat) counted once: the base of `averagePassed`.
     * It equals the item count only for a one-target, single-repeat run. Errored or skipped ones
     * are not in it. Absent when the server did not count (older runs).
     */
    decidedItems: z.number().int().nonnegative().optional(),
  })
  .strict();
export interface ExperimentRunEvaluationSummarySchema extends Named<
  typeof experimentRunEvaluationSummarySchemaDefinition
> {}
export const experimentRunEvaluationSummarySchema: ExperimentRunEvaluationSummarySchema =
  experimentRunEvaluationSummarySchemaDefinition;

const experimentRunSummarySchemaDefinition = z
  .object({
    datasetCost: z.number().optional(),
    evaluationsCost: z.number().optional(),
    datasetAverageCost: z.number().optional(),
    datasetAverageDuration: z.number().optional(),
    evaluationsAverageCost: z.number().optional(),
    evaluationsAverageDuration: z.number().optional(),
    evaluations: z.record(z.string(), experimentRunEvaluationSummarySchema),
  })
  .strict();
export interface ExperimentRunSummarySchema extends Named<
  typeof experimentRunSummarySchemaDefinition
> {}
export const experimentRunSummarySchema: ExperimentRunSummarySchema =
  experimentRunSummarySchemaDefinition;

const experimentRunTimestampsSchemaDefinition = z
  .object({
    createdAt: z.number(),
    updatedAt: z.number(),
    finishedAt: z.number().nullable().optional(),
    stoppedAt: z.number().nullable().optional(),
  })
  .strict();
export interface ExperimentRunTimestampsSchema extends Named<
  typeof experimentRunTimestampsSchemaDefinition
> {}
export const experimentRunTimestampsSchema: ExperimentRunTimestampsSchema =
  experimentRunTimestampsSchemaDefinition;

const experimentRunTargetSchemaDefinition = z
  .object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    promptId: z.string().nullable().optional(),
    promptVersion: z.number().nullable().optional(),
    agentId: z.string().nullable().optional(),
    /** The deploy label an agent target ran at, such as production; absent ran the latest. */
    agentLabel: z.string().nullable().optional(),
    /** The agent version the run resolved: the label's version when the run started. */
    agentVersion: z.number().int().positive().nullable().optional(),
    evaluatorId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    metadata: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .nullable()
      .optional(),
  })
  .strict();
export interface ExperimentRunTargetSchema extends Named<
  typeof experimentRunTargetSchemaDefinition
> {}
export const experimentRunTargetSchema: ExperimentRunTargetSchema =
  experimentRunTargetSchemaDefinition;

const experimentRunSchemaDefinition = z
  .object({
    experimentId: z.string(),
    runId: z.string(),
    workflowVersion: experimentRunWorkflowVersionSchema.nullable(),
    timestamps: experimentRunTimestampsSchema,
    progress: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
    /** Cells the run kept in flight at once; null for a run that recorded none. */
    concurrency: z.number().int().positive().nullable().optional(),
    /** How many times the run repeated every dataset row; null for a run that ran each once. */
    repeat: z.number().int().positive().nullable().optional(),
    targets: z.array(experimentRunTargetSchema).nullable().optional(),
    summary: experimentRunSummarySchema,
  })
  .strict();
export interface ExperimentRunSchema extends Named<typeof experimentRunSchemaDefinition> {}
export const experimentRunSchema: ExperimentRunSchema = experimentRunSchemaDefinition;
export type ExperimentRun = z.infer<typeof experimentRunSchema>;

const experimentRunAggregateSchemaDefinition = z
  .object({
    runsCount: z.number().int().nonnegative(),
    lastRunAt: z.number().nullable(),
  })
  .strict();
export interface ExperimentRunAggregateSchema extends Named<
  typeof experimentRunAggregateSchemaDefinition
> {}
export const experimentRunAggregateSchema: ExperimentRunAggregateSchema =
  experimentRunAggregateSchemaDefinition;
export type ExperimentRunAggregate = z.infer<typeof experimentRunAggregateSchema>;

/**
 * One experiment's total run history and its latest run, for the evaluations list. `runsCount` is
 * the total history; `latestRun` is the evidence that verifies the newest run, which is what a
 * capped detail read is compared against.
 */
const experimentRunListingSummarySchemaDefinition = z
  .object({
    runsCount: z.number().int().nonnegative(),
    latestRun: z.object({ timestamps: experimentRunTimestampsSchema }).nullable(),
  })
  .strict();
export interface ExperimentRunListingSummarySchema extends Named<
  typeof experimentRunListingSummarySchemaDefinition
> {}
export const experimentRunListingSummarySchema: ExperimentRunListingSummarySchema =
  experimentRunListingSummarySchemaDefinition;
export type ExperimentRunListingSummary = z.infer<typeof experimentRunListingSummarySchema>;

const experimentRunSummaryListInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentIds: z.array(z.string()).optional(),
  })
  .strict();
export interface ExperimentRunSummaryListInputSchema extends Named<
  typeof experimentRunSummaryListInputSchemaDefinition
> {}
export const experimentRunSummaryListInputSchema: ExperimentRunSummaryListInputSchema =
  experimentRunSummaryListInputSchemaDefinition;
export type ExperimentRunSummaryListInput = z.infer<typeof experimentRunSummaryListInputSchema>;

export const serializedHandledErrorSchema = canonicalSerializedHandledErrorSchema;

/**
 * The eventing command shape intentionally retains Zod's default unknown-key
 * stripping behaviour. Existing event commands accepted this shape before the
 * canonical Experiment service owned it.
 */
const experimentRunCommandTargetSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  promptId: z.string().nullable().optional(),
  promptVersion: z.number().nullable().optional(),
  agentId: z.string().nullable().optional(),
  /** The deploy label an agent target ran at, such as production; absent ran the latest. */
  agentLabel: z.string().nullable().optional(),
  /** The agent version the run resolved: the label's version when the run started. */
  agentVersion: z.number().int().positive().nullable().optional(),
  evaluatorId: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .nullable()
    .optional(),
});
export interface ExperimentRunCommandTargetSchema extends Named<
  typeof experimentRunCommandTargetSchemaDefinition
> {}
export const experimentRunCommandTargetSchema: ExperimentRunCommandTargetSchema =
  experimentRunCommandTargetSchemaDefinition;
export type ExperimentRunCommandTarget = z.infer<typeof experimentRunCommandTargetSchema>;

const startExperimentRunInputSchemaDefinition = z.object({
  tenantId: z.string(),
  runId: z.string(),
  experimentId: z.string(),
  workflowVersionId: z.string().nullable().optional(),
  total: z.number(),
  targets: z.array(experimentRunCommandTargetSchema),
  occurredAt: z.number(),
});
export interface StartExperimentRunInputSchema extends Named<
  typeof startExperimentRunInputSchemaDefinition
> {}
export const startExperimentRunInputSchema: StartExperimentRunInputSchema =
  startExperimentRunInputSchemaDefinition;
export type StartExperimentRunInput = z.infer<typeof startExperimentRunInputSchema>;

const recordTargetResultInputSchemaDefinition = z.object({
  tenantId: z.string(),
  runId: z.string(),
  experimentId: z.string(),
  index: z.number(),
  targetId: z.string(),
  entry: jsonRecordSchema,
  predicted: jsonRecordSchema.nullable().optional(),
  cost: z.number().nullable().optional(),
  duration: z.number().nullable().optional(),
  error: z.string().nullable().optional(),
  domainError: serializedHandledErrorSchema.nullable().optional(),
  traceId: z.string().nullable().optional(),
  targets: z.array(experimentRunCommandTargetSchema).optional(),
  /** Copied into the run from the board, not produced by it: recorded but never streamed. */
  carriedOver: z.boolean().optional(),
  occurredAt: z.number(),
});
export interface RecordTargetResultInputSchema extends Named<
  typeof recordTargetResultInputSchemaDefinition
> {}
export const recordTargetResultInputSchema: RecordTargetResultInputSchema =
  recordTargetResultInputSchemaDefinition;
export type RecordTargetResultInput = z.infer<typeof recordTargetResultInputSchema>;

const recordEvaluatorResultInputSchemaDefinition = z.object({
  tenantId: z.string(),
  runId: z.string(),
  experimentId: z.string(),
  index: z.number(),
  targetId: z.string(),
  evaluatorId: z.string(),
  evaluatorName: z.string().nullable().optional(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable().optional(),
  label: z.string().nullable().optional(),
  passed: z.boolean().nullable().optional(),
  details: z.string().nullable().optional(),
  cost: z.number().nullable().optional(),
  inputs: jsonRecordSchema.nullable().optional(),
  duration: z.number().nullable().optional(),
  errorType: z.string().nullable().optional(),
  /** Why it failed, when the place that failed said so. */
  reason: z.string().nullable().optional(),
  traceback: z.array(z.string()).nullable().optional(),
  domainError: serializedHandledErrorSchema.nullable().optional(),
  /** Copied into the run from the board, not produced by it: recorded but never streamed. */
  carriedOver: z.boolean().optional(),
  occurredAt: z.number(),
});
export interface RecordEvaluatorResultInputSchema extends Named<
  typeof recordEvaluatorResultInputSchemaDefinition
> {}
export const recordEvaluatorResultInputSchema: RecordEvaluatorResultInputSchema =
  recordEvaluatorResultInputSchemaDefinition;
export type RecordEvaluatorResultInput = z.infer<typeof recordEvaluatorResultInputSchema>;

/** How many rows and verdicts a run reported in total, as its reporter counted them. */
const experimentRunExpectedCountsSchemaDefinition = z
  .object({
    dataset: z.number().int().nonnegative(),
    evaluations: z.number().int().nonnegative(),
  })
  .strict();
export interface ExperimentRunExpectedCountsSchema extends Named<
  typeof experimentRunExpectedCountsSchemaDefinition
> {}
export const experimentRunExpectedCountsSchema: ExperimentRunExpectedCountsSchema =
  experimentRunExpectedCountsSchemaDefinition;
export type ExperimentRunExpectedCounts = z.infer<typeof experimentRunExpectedCountsSchema>;

const completeExperimentRunInputSchemaDefinition = z.object({
  tenantId: z.string(),
  runId: z.string(),
  experimentId: z.string(),
  finishedAt: z.number().nullable().optional(),
  stoppedAt: z.number().nullable().optional(),
  expected: experimentRunExpectedCountsSchema.optional(),
  occurredAt: z.number(),
});
export interface CompleteExperimentRunInputSchema extends Named<
  typeof completeExperimentRunInputSchemaDefinition
> {}
export const completeExperimentRunInputSchema: CompleteExperimentRunInputSchema =
  completeExperimentRunInputSchemaDefinition;
export type CompleteExperimentRunInput = z.infer<typeof completeExperimentRunInputSchema>;

const experimentRunDatasetEntrySchemaDefinition = z
  .object({
    index: z.number().int(),
    targetId: z.string().nullable().optional(),
    entry: jsonRecordSchema,
    predicted: jsonRecordSchema.optional(),
    cost: z.number().nullable().optional(),
    duration: z.number().nullable().optional(),
    error: z.string().nullable().optional(),
    domainError: serializedHandledErrorSchema.optional(),
    traceId: z.string().nullable().optional(),
  })
  .strict();
export interface ExperimentRunDatasetEntrySchema extends Named<
  typeof experimentRunDatasetEntrySchemaDefinition
> {}
export const experimentRunDatasetEntrySchema: ExperimentRunDatasetEntrySchema =
  experimentRunDatasetEntrySchemaDefinition;

const experimentRunEvaluationSchemaDefinition = z
  .object({
    evaluator: z.string(),
    name: z.string().nullable().optional(),
    targetId: z.string().nullable().optional(),
    status: z.enum(["processed", "skipped", "error"]),
    index: z.number().int(),
    score: z.number().nullable().optional(),
    label: z.string().nullable().optional(),
    passed: z.boolean().nullable().optional(),
    details: z.string().nullable().optional(),
    cost: z.number().nullable().optional(),
    duration: z.number().nullable().optional(),
    inputs: jsonRecordSchema.nullable().optional(),
  })
  .strict();
export interface ExperimentRunEvaluationSchema extends Named<
  typeof experimentRunEvaluationSchemaDefinition
> {}
export const experimentRunEvaluationSchema: ExperimentRunEvaluationSchema =
  experimentRunEvaluationSchemaDefinition;

const experimentRunStoredCountSchema = z
  .object({
    received: z.number().int().nonnegative(),
    expected: z.number().int().nonnegative().nullable(),
  })
  .strict();

/**
 * What is stored of a run against what the run reported. Results are stored after they are
 * reported, so a read can hold part of a run; `expected` is null when the run reported no counts.
 */
const experimentRunCompletenessSchemaDefinition = z
  .object({
    complete: z.boolean(),
    dataset: experimentRunStoredCountSchema,
    evaluations: experimentRunStoredCountSchema,
  })
  .strict();
export interface ExperimentRunCompletenessSchema extends Named<
  typeof experimentRunCompletenessSchemaDefinition
> {}
export const experimentRunCompletenessSchema: ExperimentRunCompletenessSchema =
  experimentRunCompletenessSchemaDefinition;
export type ExperimentRunCompleteness = z.infer<typeof experimentRunCompletenessSchema>;

const experimentRunWithItemsSchemaDefinition = z
  .object({
    experimentId: z.string(),
    runId: z.string(),
    projectId: z.string(),
    workflowVersionId: z.string().nullable().optional(),
    progress: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
    /** Cells the run kept in flight at once; null for a run that recorded none. */
    concurrency: z.number().int().positive().nullable().optional(),
    /** How many times the run repeated every dataset row; null for a run that ran each once. */
    repeat: z.number().int().positive().nullable().optional(),
    targets: z.array(experimentRunTargetSchema).nullable().optional(),
    dataset: z.array(experimentRunDatasetEntrySchema),
    evaluations: z.array(experimentRunEvaluationSchema),
    timestamps: experimentRunTimestampsSchema,
    completeness: experimentRunCompletenessSchema,
  })
  .strict();
export interface ExperimentRunWithItemsSchema extends Named<
  typeof experimentRunWithItemsSchemaDefinition
> {}
export const experimentRunWithItemsSchema: ExperimentRunWithItemsSchema =
  experimentRunWithItemsSchemaDefinition;
export type ExperimentRunWithItems = z.infer<typeof experimentRunWithItemsSchema>;

const experimentRunListInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentIds: z.array(z.string()),
  })
  .strict();
export interface ExperimentRunListInputSchema extends Named<
  typeof experimentRunListInputSchemaDefinition
> {}
export const experimentRunListInputSchema: ExperimentRunListInputSchema =
  experimentRunListInputSchemaDefinition;
export type ExperimentRunListInput = z.infer<typeof experimentRunListInputSchema>;

const experimentRunPageInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentId: z.string(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive().max(200),
  })
  .strict();
export interface ExperimentRunPageInputSchema extends Named<
  typeof experimentRunPageInputSchemaDefinition
> {}
export const experimentRunPageInputSchema: ExperimentRunPageInputSchema =
  experimentRunPageInputSchemaDefinition;
export type ExperimentRunPageInput = z.infer<typeof experimentRunPageInputSchema>;

const experimentRunLookupSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentId: z.string(),
    runId: z.string(),
  })
  .strict();
export interface ExperimentRunLookupSchema extends Named<
  typeof experimentRunLookupSchemaDefinition
> {}
export const experimentRunLookupSchema: ExperimentRunLookupSchema =
  experimentRunLookupSchemaDefinition;
export type ExperimentRunLookup = z.infer<typeof experimentRunLookupSchema>;

const experimentRunSlugPageInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentSlug: z.string(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive().max(200),
  })
  .strict();
export interface ExperimentRunSlugPageInputSchema extends Named<
  typeof experimentRunSlugPageInputSchemaDefinition
> {}
export const experimentRunSlugPageInputSchema: ExperimentRunSlugPageInputSchema =
  experimentRunSlugPageInputSchemaDefinition;
export type ExperimentRunSlugPageInput = z.infer<typeof experimentRunSlugPageInputSchema>;

// People's thumbs up or down, with an optional comment, on one stored output of an experiment.

/** The longest comment a person may leave on one output. */
export const RESULT_FEEDBACK_COMMENT_MAX_LENGTH = 2000;

/** The longest category a person may put on one output. */
export const RESULT_FEEDBACK_CATEGORY_MAX_LENGTH = 60;

/** What a refused category says, in the words shown beside the field. */
export const RESULT_FEEDBACK_CATEGORY_REASON =
  "Use letters, numbers or emoji; hidden characters are not allowed";

/** A joiner or variation selector that holds an emoji sequence together stays; others go. */
const EMOJI_JOINERS =
  /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})/gu;

/**
 * Control characters (tabs and line breaks too), format ones such as a zero-width space, and line
 * and paragraph separators.
 */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Characters that print as blank although they are letters or symbols. */
const BLANK_LOOKING = /[\u115F\u1160\u3164\u2800\uFFA0]/g;

/** A category as it is stored: runs of spaces become one and the padding goes. */
export const normaliseResultFeedbackCategory = (text: string): string =>
  text.replace(/\s+/g, " ").trim();

/** Each category once, in order; "Wrong tone" and "wrong tone" are one, first spelling kept. */
export const distinctResultFeedbackCategories = (
  categories: Iterable<string | null | undefined>,
): string[] => {
  const seen = new Map<string, string>();
  for (const category of categories) {
    if (category && !seen.has(category.toLowerCase())) seen.set(category.toLowerCase(), category);
  }
  return [...seen.values()];
};

/** Text a person can see: no hidden characters, and something besides fillers and marks. */
const isVisibleCategory = (text: string): boolean => {
  const cleaned = normaliseResultFeedbackCategory(text);
  if (cleaned === "") return true;
  if (HIDDEN_CHARACTERS.test(text.replace(EMOJI_JOINERS, ""))) return false;
  return cleaned.replace(BLANK_LOOKING, "").replace(/[\p{M}\s]/gu, "") !== "";
};

const resultFeedbackCategorySchemaDefinition = z
  .string()
  .refine(isVisibleCategory, RESULT_FEEDBACK_CATEGORY_REASON)
  .transform(normaliseResultFeedbackCategory)
  .pipe(z.string().max(RESULT_FEEDBACK_CATEGORY_MAX_LENGTH));
export interface ResultFeedbackCategorySchema extends Named<
  typeof resultFeedbackCategorySchemaDefinition
> {}
/** One line of visible text, cleaned: space runs become one and the limit counts what is stored. */
export const resultFeedbackCategorySchema: ResultFeedbackCategorySchema =
  resultFeedbackCategorySchemaDefinition;

/** How many suggestions a list offers: the categories used most recently in the experiment. */
export const RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT = 50;

const resultFeedbackVerdictSchemaDefinition = z.enum(["up", "down"]);
export interface ResultFeedbackVerdictSchema extends Named<
  typeof resultFeedbackVerdictSchemaDefinition
> {}
export const resultFeedbackVerdictSchema: ResultFeedbackVerdictSchema =
  resultFeedbackVerdictSchemaDefinition;
export type ResultFeedbackVerdict = z.infer<typeof resultFeedbackVerdictSchema>;

/** `setResultFeedback`: the output is named by where it was seen; the server reads the rest. */
const setResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  runId: z.string().min(1),
  rowIndex: z.number().int().min(0),
  targetId: z.string().min(1),
  traceId: z.string().nullable(),
  verdict: resultFeedbackVerdictSchema,
  comment: z.string().max(RESULT_FEEDBACK_COMMENT_MAX_LENGTH).optional(),
  /**
   * Left out keeps the saved category; empty text clears it. One line of visible text: control,
   * invisible and line-break characters are refused, runs of spaces become one, and the limit
   * counts what is stored.
   */
  category: resultFeedbackCategorySchema.optional(),
});
export interface SetResultFeedbackInputSchema extends Named<
  typeof setResultFeedbackInputSchemaDefinition
> {}
export const setResultFeedbackInputSchema: SetResultFeedbackInputSchema =
  setResultFeedbackInputSchemaDefinition;
export type SetResultFeedbackInput = z.infer<typeof setResultFeedbackInputSchema>;

const removeResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  id: z.string().min(1),
});
export interface RemoveResultFeedbackInputSchema extends Named<
  typeof removeResultFeedbackInputSchemaDefinition
> {}
export const removeResultFeedbackInputSchema: RemoveResultFeedbackInputSchema =
  removeResultFeedbackInputSchemaDefinition;
export type RemoveResultFeedbackInput = z.infer<typeof removeResultFeedbackInputSchema>;

const listResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  runId: z.string().min(1),
});
export interface ListResultFeedbackInputSchema extends Named<
  typeof listResultFeedbackInputSchemaDefinition
> {}
export const listResultFeedbackInputSchema: ListResultFeedbackInputSchema =
  listResultFeedbackInputSchemaDefinition;
export type ListResultFeedbackInput = z.infer<typeof listResultFeedbackInputSchema>;

const resultFeedbackAuthorSchemaDefinition = z.object({
  id: z.string(),
  name: z.string().nullable(),
});
export interface ResultFeedbackAuthorSchema extends Named<
  typeof resultFeedbackAuthorSchemaDefinition
> {}
export const resultFeedbackAuthorSchema: ResultFeedbackAuthorSchema =
  resultFeedbackAuthorSchemaDefinition;

const resultFeedbackEntrySchemaDefinition = z.object({
  id: z.string(),
  rowIndex: z.number().int(),
  targetId: z.string(),
  traceId: z.string().nullable(),
  runId: z.string(),
  verdict: resultFeedbackVerdictSchema,
  comment: z.string().nullable(),
  /** A short free-text label, such as "wrong tone"; null when the person gave none. */
  category: z.string().nullable(),
  /** Null once the author's account is erased. */
  author: resultFeedbackAuthorSchema.nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** False while the run has not stored the cell yet; only a traced cell is then returned. */
  isStoredInRun: z.boolean(),
});
export interface ResultFeedbackEntrySchema extends Named<
  typeof resultFeedbackEntrySchemaDefinition
> {}
export const resultFeedbackEntrySchema: ResultFeedbackEntrySchema =
  resultFeedbackEntrySchemaDefinition;
export type ResultFeedbackEntry = z.infer<typeof resultFeedbackEntrySchema>;

const resultFeedbackListSchemaDefinition = z.object({
  entries: z.array(resultFeedbackEntrySchema),
  /** Categories used anywhere in the experiment, newest first, to suggest when typing one. */
  categories: z.array(z.string()),
  /** The newest 5,000 verdicts were read; older ones are not shown. */
  isTruncated: z.boolean(),
});
export interface ResultFeedbackListSchema extends Named<
  typeof resultFeedbackListSchemaDefinition
> {}
export const resultFeedbackListSchema: ResultFeedbackListSchema =
  resultFeedbackListSchemaDefinition;
export type ResultFeedbackList = z.infer<typeof resultFeedbackListSchema>;

/** The tRPC answer: the same entries, each marked when the caller wrote it. */
const resultFeedbackOwnedListSchemaDefinition = z.object({
  entries: z.array(z.object({ ...resultFeedbackEntrySchema.shape, isOwn: z.boolean() })),
  categories: z.array(z.string()),
  isTruncated: z.boolean(),
});
export interface ResultFeedbackOwnedListSchema extends Named<
  typeof resultFeedbackOwnedListSchemaDefinition
> {}
export const resultFeedbackOwnedListSchema: ResultFeedbackOwnedListSchema =
  resultFeedbackOwnedListSchemaDefinition;

/** The verdict as the caller's own row stands after a set. */
const resultFeedbackSavedSchemaDefinition = z.object({
  ...resultFeedbackEntrySchema.shape,
  isOwn: z.literal(true),
});
export interface ResultFeedbackSavedSchema extends Named<
  typeof resultFeedbackSavedSchemaDefinition
> {}
export const resultFeedbackSavedSchema: ResultFeedbackSavedSchema =
  resultFeedbackSavedSchemaDefinition;
