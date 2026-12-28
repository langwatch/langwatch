/**
 * What the Instant Evals family accepts and what it answers.
 *
 * @see modules/instant-eval/specs/instant-eval-api.feature
 */

import { MAX_LWQL_LENGTH } from "@langwatch/analytics-contract";
import type { RestProjectCredentialPrincipal } from "@langwatch/authorization";
import { INSTANT_EVAL_CLASSIFIER_LIMITS } from "@langwatch/instant-eval-judge-contract";
import { defineMiddlewareContext, type Named } from "@langwatch/module";
import { z } from "zod";

import {
  INSTANT_EVAL_JUDGMENT_STATUSES,
  INSTANT_EVAL_MAX_ROW_CAP,
  INSTANT_EVAL_MAX_SHORTHAND_QUESTIONS,
  INSTANT_EVAL_RESULTS_CEILING,
  INSTANT_EVAL_RUN_STATUSES,
  INSTANT_EVAL_SAMPLE_CEILING,
  INSTANT_EVAL_TARGETS,
  INSTANT_EVAL_TRACE_RESULT_SOURCES,
} from "./instant-eval-limits.ts";

/** A bound parameter's value: scalars only, as the query family publishes. */
const parameterValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const instantEvalParametersSchemaDefinition = z.record(z.string(), parameterValueSchema);
export interface InstantEvalParametersSchema extends Named<
  typeof instantEvalParametersSchemaDefinition
> {}
export const instantEvalParametersSchema: InstantEvalParametersSchema =
  instantEvalParametersSchemaDefinition;

/**
 * What a stored run reads back: scalars as a caller bound them, plus the one
 * list a run started from the explorer binds its resolved trace ids under.
 */
const instantEvalStoredParametersSchemaDefinition = z.record(
  z.string(),
  z.union([parameterValueSchema, z.array(z.string())]),
);
export interface InstantEvalStoredParametersSchema extends Named<
  typeof instantEvalStoredParametersSchemaDefinition
> {}
export const instantEvalStoredParametersSchema: InstantEvalStoredParametersSchema =
  instantEvalStoredParametersSchemaDefinition;

const QUERY_BOOLEAN_SPELLINGS = ["true", "1", "yes", "false", "0", "no"] as const;
const QUERY_BOOLEAN_TRUE: readonly string[] = ["true", "1", "yes"];

/**
 * A query-string boolean that may also be absent. Enumerated rather than
 * coerced: `z.coerce.boolean()` reads "false" as true, which turns a filter
 * into its opposite.
 */
const optionalQueryBoolean = z
  .enum(QUERY_BOOLEAN_SPELLINGS)
  .optional()
  .transform((raw) => (raw === undefined ? undefined : QUERY_BOOLEAN_TRUE.includes(raw)));

/**
 * A string carrying something other than whitespace: `min(1)` alone accepts
 * three spaces, which reach the judge as an empty prompt and are billed.
 */
const written = (schema: z.ZodString) =>
  schema.refine((value) => value.trim().length > 0, {
    message: "Write something other than whitespace.",
  });

/** One named option of a category question. */
const instantEvalShorthandOptionSchemaDefinition = z.object({
  name: written(z.string().min(1).max(100)).describe(
    "What the column holds when this option is the answer.",
  ),
  description: written(z.string().min(1).max(500)).describe(
    "What this option means, in your own words.",
  ),
});
export interface InstantEvalShorthandOptionSchema extends Named<
  typeof instantEvalShorthandOptionSchemaDefinition
> {}
export const instantEvalShorthandOptionSchema: InstantEvalShorthandOptionSchema =
  instantEvalShorthandOptionSchemaDefinition;

const instantEvalShorthandQuestionSchemaDefinition = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "What to call this question. It becomes the statement's output column and the name every judgement is filed under. Defaults to q1, q2 and so on.",
    ),
  kind: z
    .enum(["boolean", "score", "category"])
    .optional()
    .default("boolean")
    .describe(
      "What kind of answer you want: a yes or no, a rating on a scale, or one of a list of options.",
    ),
  instructions: written(z.string().min(1).max(2_000)).describe(
    "The question, in your own words, as you would write it for a human reader.",
  ),
  criteria: z
    .array(written(z.string().min(1).max(500)))
    .length(2)
    .optional()
    .describe(
      "For a yes or no question: what counts as yes, then what counts as no. Cannot be combined with a threshold.",
    ),
  threshold: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      "For a yes or no question: the probability at or above which the answer counts as yes. Without one the column carries the probability itself and a run draws the line at an even chance.",
    ),
  range: z
    .object({
      min: z.number().int().describe("The lowest level of the scale."),
      max: z.number().int().describe("The highest level of the scale."),
    })
    .optional()
    .describe("For a rating: the two ends of the scale."),
  options: z
    .array(instantEvalShorthandOptionSchema)
    .min(2)
    .max(INSTANT_EVAL_CLASSIFIER_LIMITS.maxCategoryOptions)
    .optional()
    .describe("For a choice: the options to pick between."),
});
export interface InstantEvalShorthandQuestionSchema extends Named<
  typeof instantEvalShorthandQuestionSchemaDefinition
> {}
export const instantEvalShorthandQuestionSchema: InstantEvalShorthandQuestionSchema =
  instantEvalShorthandQuestionSchemaDefinition;

export type InstantEvalShorthandQuestion = z.infer<typeof instantEvalShorthandQuestionSchema>;

const instantEvalShorthandSchemaDefinition = z.object({
  target: z
    .enum(INSTANT_EVAL_TARGETS)
    .describe("What one judged row is: a trace, a conversation, or one model call."),
  filter: z
    .string()
    .max(4_000)
    .optional()
    .describe(
      "A trace filter, in the language the trace explorer's search bar speaks, narrowing which rows are judged.",
    ),
  start: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe("The oldest instant to judge, as an ISO 8601 timestamp. Defaults to seven days ago."),
  end: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe("The newest instant to judge. Defaults to now."),
  questions: z
    .array(instantEvalShorthandQuestionSchema)
    // Bounded by count here as well as in the column builder, so a list far
    // over the ceiling is refused by its own size rather than by a budget.
    .min(1)
    .max(INSTANT_EVAL_MAX_SHORTHAND_QUESTIONS)
    .describe("What to ask of each row. One classification asks them all."),
});
export interface InstantEvalShorthandSchema extends Named<
  typeof instantEvalShorthandSchemaDefinition
> {}
export const instantEvalShorthandSchema: InstantEvalShorthandSchema =
  instantEvalShorthandSchemaDefinition;

export type InstantEvalShorthandInput = z.infer<typeof instantEvalShorthandSchema>;

const instantEvalRunInputSchemaDefinition = z.object({
  // Never trimmed or rewritten: a run hands the statement back so an agent can
  // copy it, edit it and resubmit, which only works if it is the one sent.
  sql: z
    .string()
    .min(1)
    .max(MAX_LWQL_LENGTH)
    .optional()
    .describe(
      "The LangWatchQL statement to judge. It must project TraceId and at least one eval function column. Send this or target, never both.",
    ),
  parameters: instantEvalParametersSchema
    .optional()
    .describe("Values for the parameters the statement declares."),
  target: z
    .enum(INSTANT_EVAL_TARGETS)
    .optional()
    .describe(
      "What one judged row is, in place of a statement: a trace, a conversation, or one model call. The statement is written for you from this and the questions, and handed back on the run so you can edit it and resubmit.",
    ),
  filter: z
    .string()
    .max(4_000)
    .optional()
    .describe(
      "With target: a trace filter, in the language the trace explorer's search bar speaks, narrowing which rows are judged.",
    ),
  start: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      "With target: the oldest instant to judge, as an ISO 8601 timestamp. Defaults to seven days ago.",
    ),
  end: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe("With target: the newest instant to judge. Defaults to now."),
  questions: z
    .array(instantEvalShorthandQuestionSchema)
    .optional()
    .describe(
      "With target: what to ask of each row. One classification asks them all per row, and the question text is part of what that classification is priced on; the estimate endpoint prices the exact set.",
    ),
  name: z.string().min(1).max(200).optional().describe("What to call the run. Yours to choose."),
  limit: z
    .number()
    .int()
    .positive()
    .max(INSTANT_EVAL_MAX_ROW_CAP)
    .optional()
    .describe(
      "Rows the run may judge. Ten thousand by default on every plan, up to one hundred thousand on a plan that lifts the cap.",
    ),
  confirmedMaxPriceUsd: z
    .number()
    .positive()
    .optional()
    .describe(
      "The priceUsd of an estimate whose isPriceMaximum was true, to hold the run to it. The run is never charged more: rows it has no room for are skipped as query_cost_ceiling, and a run that can no longer be held to a maximum is refused, so estimate it again. The estimate endpoint ignores it.",
    ),
});
export interface InstantEvalRunInputSchema extends Named<
  typeof instantEvalRunInputSchemaDefinition
> {}
export const instantEvalRunInputSchema: InstantEvalRunInputSchema =
  instantEvalRunInputSchemaDefinition;

export type InstantEvalRunInputBody = z.infer<typeof instantEvalRunInputSchema>;

/** A cancel takes no body: the run travels in the path. */
const cancelInstantEvalRunBodySchemaDefinition = z.object({});
export interface CancelInstantEvalRunBodySchema extends Named<
  typeof cancelInstantEvalRunBodySchemaDefinition
> {}
export const cancelInstantEvalRunBodySchema: CancelInstantEvalRunBodySchema =
  cancelInstantEvalRunBodySchemaDefinition;

const instantEvalIdParamsSchemaDefinition = z.object({
  id: z.string().min(1).describe("The run id."),
});
export interface InstantEvalIdParamsSchema extends Named<
  typeof instantEvalIdParamsSchemaDefinition
> {}
export const instantEvalIdParamsSchema: InstantEvalIdParamsSchema =
  instantEvalIdParamsSchemaDefinition;

const instantEvalListQuerySchemaDefinition = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(20)
      .describe("Runs to list, at most one hundred."),
    before: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        "List runs accepted strictly before this instant, as an ISO 8601 timestamp. Half of the list's cursor: pass `beforeId` with it.",
      ),
    beforeId: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The id of the last run of the previous page. Two runs can share an instant, so this is what keeps a page from skipping the others written in the same millisecond.",
      ),
  })
  // The two halves are one cursor: half of it pages from an instant with no
  // tie-break or from an id with no anchor, and either skips rows silently.
  .superRefine((query, ctx) => {
    if ((query.before === undefined) === (query.beforeId === undefined)) return;
    const missing = query.before === undefined ? "before" : "beforeId";
    const given = missing === "before" ? "beforeId" : "before";
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [missing],
      message: `${missing} is required when ${given} is given: the two together are the list's cursor.`,
    });
  });
export interface InstantEvalListQuerySchema extends Named<
  typeof instantEvalListQuerySchemaDefinition
> {}
export const instantEvalListQuerySchema: InstantEvalListQuerySchema =
  instantEvalListQuerySchemaDefinition;

const instantEvalResultsQuerySchemaDefinition = z.object({
  questionId: z.string().min(1).optional().describe("Only this question's judgements."),
  matched: optionalQueryBoolean.describe(
    "Only judgements that matched, or only those that did not. Omit for both.",
  ),
  status: z
    .enum(INSTANT_EVAL_JUDGMENT_STATUSES)
    .optional()
    .describe("Only judgements in this state."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INSTANT_EVAL_RESULTS_CEILING)
    .optional()
    .default(100)
    .describe("Judgements per page, at most one thousand."),
  cursor: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe("The cursor the previous page answered with."),
});
export interface InstantEvalResultsQuerySchema extends Named<
  typeof instantEvalResultsQuerySchemaDefinition
> {}
export const instantEvalResultsQuerySchema: InstantEvalResultsQuerySchema =
  instantEvalResultsQuerySchemaDefinition;

const instantEvalSampleQuerySchemaDefinition = z.object({
  n: z.coerce
    .number()
    .int()
    .min(1)
    .max(INSTANT_EVAL_SAMPLE_CEILING)
    .optional()
    .default(5)
    .describe("Rows to re-read, at most twenty five."),
});
export interface InstantEvalSampleQuerySchema extends Named<
  typeof instantEvalSampleQuerySchemaDefinition
> {}
export const instantEvalSampleQuerySchema: InstantEvalSampleQuerySchema =
  instantEvalSampleQuerySchemaDefinition;

export type InstantEvalResultsQuery = z.infer<typeof instantEvalResultsQuerySchema>;
export type InstantEvalSampleQuery = z.infer<typeof instantEvalSampleQuerySchema>;

const instantEvalRunQuestionSchema = z.object({
  id: z
    .string()
    .describe(
      "The statement's own output column, which is the name this question is addressed by everywhere else.",
    ),
  function: z.string().describe("The eval function that asked it."),
  kind: z
    .enum(["boolean", "score", "category"])
    .describe("What kind of answer the question takes."),
  reads: z.string().describe("Which part of the verdict the statement's column carries."),
  threshold: z
    .number()
    .nullable()
    .describe(
      "Where a boolean question's probability becomes a pass. Null for a question that is not a boolean.",
    ),
});

export type InstantEvalRunQuestionWire = z.infer<typeof instantEvalRunQuestionSchema>;

const instantEvalRunSchemaDefinition = z.object({
  id: z.string().describe("The run id."),
  name: z.string().nullable().describe("What the run was called, if anything."),
  sql: z.string().describe("The statement, exactly as submitted."),
  parameters: instantEvalStoredParametersSchema.describe(
    "The values the statement's parameters were filled with.",
  ),
  questions: z
    .array(instantEvalRunQuestionSchema)
    .describe(
      "One entry per eval function the statement projects, derived from it when the run was accepted.",
    ),
  limit: z.number().int().describe("Rows this run may judge."),
  status: z.enum(INSTANT_EVAL_RUN_STATUSES).describe("Where the run is in its life."),
  total: z
    .number()
    .int()
    .nullable()
    .describe("Rows the run found, bounded by its limit. Null until it has looked."),
  progress: z.number().int().describe("Rows judged so far."),
  matched: z
    .number()
    .int()
    .nullable()
    .describe(
      "Judgements that matched, across this run's boolean questions. Null when the run asked none: a score or a category question has no match to count.",
    ),
  matchedByQuestion: z
    .record(z.string(), z.number())
    .describe(
      "Per question: matches for a boolean question, judged rows for a score or a category one.",
    ),
  failed: z.number().int().describe("Rows the judge could not answer."),
  skipped: z.number().int().describe("Rows the judge declined to answer."),
  tokens: z.number().int().describe("Input tokens the judge billed for."),
  priceUsd: z
    .number()
    .describe(
      "What you have been charged for this run so far, in United States dollars. The rows judged are charged when the run ends. A failed attempt or a late model answer is added when it is charged, which can be after the run ends; if adding it fails, it is billed but missing here.",
    ),
  error: z
    .string()
    .nullable()
    .describe("The code of the failure that ended the run, when one did."),
  createdAt: z.string().describe("When the run was accepted."),
  updatedAt: z.string().describe("When the run was last written to."),
  startedAt: z.string().nullable().describe("When the run began reading rows."),
  finishedAt: z.string().nullable().describe("When the run ended."),
});
export interface InstantEvalRunSchema extends Named<typeof instantEvalRunSchemaDefinition> {}
export const instantEvalRunSchema: InstantEvalRunSchema = instantEvalRunSchemaDefinition;

const instantEvalEstimateSchemaDefinition = z.object({
  rows: z.number().int().describe("Rows the statement matches, bounded by the run's limit."),
  isRowsCapped: z
    .boolean()
    .describe("Whether the statement matches more rows than the run may judge."),
  avgTokens: z
    .number()
    .int()
    .describe("Input tokens one judged row sends, measured from a sample."),
  totalTokens: z.number().int().describe("Input tokens the whole run would send."),
  requests: z.number().int().describe("Classifications the run would make, one per judged row."),
  priceUsd: z
    .number()
    .describe(
      "What the run would cost you, in United States dollars, or the most it can cost when isPriceMaximum is true.",
    ),
  isPriceMaximum: z
    .boolean()
    .optional()
    .describe(
      "True when priceUsd is the most the run can cost rather than a typical price, for the data at the time of the estimate; left out otherwise. Send priceUsd back as confirmedMaxPriceUsd to hold the run to it when the data may change in between.",
    ),
  freeBudgetRemainingUsd: z
    .number()
    .optional()
    .describe(
      "What is left of the free Instant Evals budget, in United States dollars. Only present for an organization without a paid plan.",
    ),
});
export interface InstantEvalEstimateSchema extends Named<
  typeof instantEvalEstimateSchemaDefinition
> {}
export const instantEvalEstimateSchema: InstantEvalEstimateSchema =
  instantEvalEstimateSchemaDefinition;

const instantEvalFreeAllowanceSchemaDefinition = z.object({
  allowance: z
    .object({
      budgetUsd: z.number().describe("The whole free allowance, in United States dollars."),
      remainingUsd: z.number().describe("What is left of it, in United States dollars."),
    })
    .nullable()
    .describe("Null where no free allowance bounds the organization: a paid plan or no billing."),
});
export interface InstantEvalFreeAllowanceSchema extends Named<
  typeof instantEvalFreeAllowanceSchemaDefinition
> {}
export const instantEvalFreeAllowanceSchema: InstantEvalFreeAllowanceSchema =
  instantEvalFreeAllowanceSchemaDefinition;

const instantEvalJudgmentSchemaDefinition = z.object({
  traceId: z.string().describe("The trace the judgement is about."),
  questionId: z.string().describe("The question it answers, named by its output column."),
  threadId: z.string().describe("The conversation the trace belongs to."),
  spanId: z.string().describe("The span the judged text was read from."),
  kind: z.string().describe("What kind of question was asked."),
  status: z
    .enum(INSTANT_EVAL_JUDGMENT_STATUSES)
    .describe("Whether the judge answered, declined, or could not answer."),
  passed: z.boolean().nullable().describe("Whether a boolean question passed its threshold."),
  score: z.number().nullable().describe("A score question's answer."),
  label: z.string().nullable().describe("A category question's answer."),
  probability: z
    .number()
    .nullable()
    .describe("How likely the judge found a boolean question's answer to be true."),
  probabilities: z
    .record(z.string(), z.number())
    .nullable()
    .describe("The full distribution behind a category answer."),
  error: z.string().nullable().describe("Why the judge could not answer, when it could not."),
  occurredAt: z.string().describe("When the judgement was made."),
});
export interface InstantEvalJudgmentSchema extends Named<
  typeof instantEvalJudgmentSchemaDefinition
> {}
export const instantEvalJudgmentSchema: InstantEvalJudgmentSchema =
  instantEvalJudgmentSchemaDefinition;

const instantEvalRunListSchemaDefinition = z.object({
  runs: z.array(instantEvalRunSchema).describe("The project's runs, newest first."),
});
export interface InstantEvalRunListSchema extends Named<
  typeof instantEvalRunListSchemaDefinition
> {}
export const instantEvalRunListSchema: InstantEvalRunListSchema =
  instantEvalRunListSchemaDefinition;

const instantEvalResultsSchemaDefinition = z.object({
  judgments: z.array(instantEvalJudgmentSchema).describe("One page of the run's judgements."),
  nextCursor: z
    .string()
    .optional()
    .describe("Pass as cursor to read the page after this one. Absent on the last page."),
});
export interface InstantEvalResultsSchema extends Named<
  typeof instantEvalResultsSchemaDefinition
> {}
export const instantEvalResultsSchema: InstantEvalResultsSchema =
  instantEvalResultsSchemaDefinition;

const instantEvalSampleSchemaDefinition = z.object({
  rows: z
    .array(z.record(z.string(), z.any()))
    .describe(
      "The statement's own rows, with each judged column holding the text that was judged rather than the verdict.",
    ),
  judgments: z.array(instantEvalJudgmentSchema).describe("The verdicts those rows received."),
});
export interface InstantEvalSampleSchema extends Named<typeof instantEvalSampleSchemaDefinition> {}
export const instantEvalSampleSchema: InstantEvalSampleSchema = instantEvalSampleSchemaDefinition;

/** One kept result on a trace (ADR-189 section 3): a question's latest verdict on one text. */
const instantEvalTraceResultSchemaDefinition = z.object({
  spanId: z.string().describe("The span the judged text was read from; empty for the trace's own."),
  judgedColumn: z
    .string()
    .describe(
      "The extraction that read the judged text: llm_readable_trace, llm_messages, llm_input_messages, llm_output_messages, llm_messages_span or trace_json; monitor for a monitor's judgment.",
    ),
  question: z.string().describe("The question as it was asked."),
  kind: z.string().describe("What kind of question was asked."),
  status: z
    .enum(INSTANT_EVAL_JUDGMENT_STATUSES)
    .describe("Judged, or failed or skipped where no judge has answered yet."),
  probability: z
    .number()
    .nullable()
    .describe("How likely the judge found a boolean question's answer to be true."),
  score: z.number().nullable().describe("A score question's answer."),
  label: z.string().nullable().describe("A category question's answer."),
  judgeModel: z.string().describe("The model that judged."),
  judgedAt: z.number().describe("When the judge answered, in epoch milliseconds."),
  source: z
    .enum(INSTANT_EVAL_TRACE_RESULT_SOURCES)
    .describe("Who asked: a quick ask, a run or a dashboard widget."),
  sourceId: z.string().describe("The id of the query, run or widget that asked."),
});
export interface InstantEvalTraceResultSchema extends Named<
  typeof instantEvalTraceResultSchemaDefinition
> {}
export const instantEvalTraceResultSchema: InstantEvalTraceResultSchema =
  instantEvalTraceResultSchemaDefinition;

export type InstantEvalRunWire = z.infer<typeof instantEvalRunSchema>;
export type InstantEvalJudgmentWire = z.infer<typeof instantEvalJudgmentSchema>;
export type InstantEvalFreeAllowance = z.infer<typeof instantEvalFreeAllowanceSchema>;
export type InstantEvalEstimateWire = z.infer<typeof instantEvalEstimateSchema>;
export type InstantEvalResultsWire = z.infer<typeof instantEvalResultsSchema>;
export type InstantEvalSampleWire = z.infer<typeof instantEvalSampleSchema>;
export type InstantEvalTraceResultWire = z.infer<typeof instantEvalTraceResultSchema>;

/**
 * The credential a request arrived on. A run reads its rows as the asker's own
 * cut of the project's content, and over REST the asker is a KEY: the door's
 * to resolve, never a handler's to reach for.
 */
export const instantEvalRestCredentialSchema: z.ZodType<RestProjectCredentialPrincipal> =
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("apiKey"),
      apiKeyId: z.string(),
      userId: z.string().nullable(),
      organizationId: z.string(),
      projectId: z.string(),
      teamId: z.string(),
      isLangySessionKey: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("cliAccessToken"),
      userId: z.string(),
      organizationId: z.string(),
      projectId: z.string(),
      teamId: z.string(),
    }),
    z.object({ kind: z.literal("legacyProjectKey") }),
  ]);

export const instantEvalRestCredential = defineMiddlewareContext(
  "instantEvalRestCredential",
  instantEvalRestCredentialSchema,
);

/** Why a self-hosted install is not released, one per remedy (main #8416). */
export const selfHostedInstantEvalOfferSchema = z.enum([
  "not_in_license",
  "switched_off",
  "not_connected",
  "ask_operator",
]);
export type SelfHostedInstantEvalOffer = z.infer<typeof selfHostedInstantEvalOfferSchema>;

/** A self-hosted organization's judge on LangWatch's model: available, or the popover's reason. */
export const selfHostedJudgeAccessSchema = z.enum([
  "available",
  ...selfHostedInstantEvalOfferSchema.options,
]);
export type SelfHostedJudgeAccess = z.infer<typeof selfHostedJudgeAccessSchema>;

/**
 * What the refusal popover offers an organization that may not judge: its own
 * switch (`enable`), a word with an organization admin (`ask_admin`), a word
 * with us (`contact_us`), or the reason a self-hosted install is not released.
 */
const instantEvalOptInOfferSchemaDefinition = z.union([
  z.enum(["enable", "ask_admin", "contact_us"]),
  selfHostedInstantEvalOfferSchema,
]);
export interface InstantEvalOptInOfferSchema extends Named<
  typeof instantEvalOptInOfferSchemaDefinition
> {}
export const instantEvalOptInOfferSchema: InstantEvalOptInOfferSchema =
  instantEvalOptInOfferSchemaDefinition;
export type InstantEvalOptInOffer = z.infer<typeof instantEvalOptInOfferSchema>;

/**
 * Whether the project is released, what the popover offers when it is not, and
 * whether the install judges through LangWatch (`viaConnect`), which is when the
 * "can't run right now" popover names the two addresses it needs (main #8416).
 */
const instantEvalOptInAccessSchemaDefinition = z.object({
  released: z.boolean(),
  /** LangWatch's own model may judge; `released` alone can mean an own decision model only. */
  hostedReleased: z.boolean(),
  offer: instantEvalOptInOfferSchema,
  viaConnect: z.boolean(),
});
export interface InstantEvalOptInAccessSchema extends Named<
  typeof instantEvalOptInAccessSchemaDefinition
> {}
export const instantEvalOptInAccessSchema: InstantEvalOptInAccessSchema =
  instantEvalOptInAccessSchemaDefinition;
export type InstantEvalOptInAccess = z.infer<typeof instantEvalOptInAccessSchema>;

/**
 * The project's Instant Evals status as a credential reads it (`GET /api/v1/instant-evals/access`):
 * no member is asked, so it names the organization's switch rather than what a member is offered.
 */
const instantEvalAccessStatusSchemaDefinition = z.object({
  released: z
    .boolean()
    .describe(
      "Whether Instant Evals are released for this project, on LangWatch's model or the project's own decision model. Released is eligibility: a run still needs its judge configured.",
    ),
  hostedReleased: z
    .boolean()
    .describe("Whether LangWatch's own model is released to judge for this project."),
  organizationSwitch: z
    .enum(["on", "off", "not_offered"])
    .describe(
      "The organization's own Instant Evals switch on LangWatch Cloud. An organization admin turns it on in Settings > Model providers. not_offered: the plan or the install decides instead, and the switch does not apply.",
    ),
});
export interface InstantEvalAccessStatusSchema extends Named<
  typeof instantEvalAccessStatusSchemaDefinition
> {}
export const instantEvalAccessStatusSchema: InstantEvalAccessStatusSchema =
  instantEvalAccessStatusSchemaDefinition;
export type InstantEvalAccessStatus = z.infer<typeof instantEvalAccessStatusSchema>;
