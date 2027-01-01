import type { Named } from "@langwatch/module";
/**
 * How an evaluator judges: one engine per evaluator version, a union on `kind`. The legacy
 * `evaluatorType` stays the public alias REST, the SDKs and MCP read (evaluator-engine-alias.ts).
 * @see dev/docs/adr/234-evaluator-engine-union.md
 */
import { z } from "zod";

export const EVALUATOR_ENGINE_KINDS = [
  "llm_judge",
  "decision",
  "agent",
  "code",
  "query",
  "specialised",
] as const;
export const evaluatorEngineKindSchema = z.enum(EVALUATOR_ENGINE_KINDS);
export type EvaluatorEngineKind = z.infer<typeof evaluatorEngineKindSchema>;

/** What a judge answers: a verdict, a number or one of a list of labels. */
export const evaluatorJudgeResultTypeSchema = z.enum(["pass_fail", "score", "category"]);
export type EvaluatorJudgeResultType = z.infer<typeof evaluatorJudgeResultTypeSchema>;

/** Where a code engine's program lives: inline on the evaluator, or a workflow it wraps. */
export const evaluatorCodeSourceSchema = z.enum(["inline", "workflow"]);
export type EvaluatorCodeSource = z.infer<typeof evaluatorCodeSourceSchema>;

/** The most answers a judge may mark as failing. */
export const JUDGE_FAIL_ON_MAX = 50;

/**
 * The answers a judge marks as bad: a run whose answer is listed fails. Absent, a pass/fail judge
 * fails on `false` and a category judge records its label with no verdict (ADR-238).
 */
const judgeFailOnSchemaDefinition = z.array(z.string().min(1)).max(JUDGE_FAIL_ON_MAX);
export interface JudgeFailOnSchema extends Named<typeof judgeFailOnSchemaDefinition> {}
export const judgeFailOnSchema: JudgeFailOnSchema = judgeFailOnSchemaDefinition;

/** The most questions a decision model judge asks beside its verdict question (ADR-240). */
export const DECISION_QUESTIONS_MAX = 4;
/** The most reason codes a decision model judge offers; "other" is added on top. */
export const DECISION_REASONS_MAX = 12;
/** The reason recorded when none of the listed ones fits. */
export const DECISION_OTHER_REASON = "other";
/** Question ids the run itself uses: the verdict question and the reason question. */
export const DECISION_RESERVED_QUESTION_IDS = ["judge", "reason"] as const;

const decisionOptionNameSchema = z.string().trim().max(64);
const decisionOptionDescriptionSchema = z.string().max(500);
const decisionOptionSchema = z.object({
  name: decisionOptionNameSchema.min(1),
  description: decisionOptionDescriptionSchema.default(""),
});
/** The most answers a category question offers. */
const DECISION_OPTIONS_MAX = 20;

/** The most levels a score question offers, which is what the judge can answer on. */
const DECISION_SCORE_LEVELS_MAX = 10;
type DecisionScoreRange = Readonly<{ min: number; max: number }>;
function isAskedOnLevels({ min, max }: DecisionScoreRange): boolean {
  return max > min && max - min + 1 <= DECISION_SCORE_LEVELS_MAX;
}
/**
 * The range a score question is asked on: its own, or ten levels when it names more than the judge
 * answers on. A save refuses such a range; one already stored still opens and runs.
 */
export function askedScoreRangeOf({ min, max }: DecisionScoreRange): { min: number; max: number } {
  return isAskedOnLevels({ min, max }) ? { min, max } : { min: 1, max: DECISION_SCORE_LEVELS_MAX };
}
const SCORE_RANGE_WORDS = `The lowest and highest score: 2 to ${DECISION_SCORE_LEVELS_MAX} whole levels, such as 1 to 5.`;
const decisionScoreRangeSchema = z
  .object({ min: z.number().int(), max: z.number().int() })
  .describe(SCORE_RANGE_WORDS);
const decisionQuestionIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "A question id is lowercase letters, digits and underscores.");

const decisionInstructionsSchema = z.string().trim().min(1).max(2000);
const booleanQuestionSchema = z.object({
  id: decisionQuestionIdSchema,
  kind: z.literal("boolean"),
  instructions: decisionInstructionsSchema,
});
const scoreQuestionSchema = z.object({
  id: decisionQuestionIdSchema,
  kind: z.literal("score"),
  instructions: decisionInstructionsSchema,
  range: decisionScoreRangeSchema,
});
const categoryQuestionSchema = z.object({
  id: decisionQuestionIdSchema,
  kind: z.literal("category"),
  instructions: decisionInstructionsSchema,
  options: z.array(decisionOptionSchema).min(2).max(DECISION_OPTIONS_MAX),
});
/**
 * A question a decision model judge asks in the same request as its verdict question. Its answer
 * is recorded in the details and never moves the verdict (ADR-240).
 */
const decisionQuestionSchemaDefinition = z.discriminatedUnion("kind", [
  booleanQuestionSchema,
  scoreQuestionSchema,
  categoryQuestionSchema,
]);
export interface DecisionQuestionSchema extends Named<typeof decisionQuestionSchemaDefinition> {}
export const decisionQuestionSchema: DecisionQuestionSchema = decisionQuestionSchemaDefinition;
export type DecisionQuestion = z.infer<typeof decisionQuestionSchema>;

const decisionQuestionsSchemaDefinition = z
  .array(decisionQuestionSchema)
  .max(DECISION_QUESTIONS_MAX);
export interface DecisionQuestionsSchema extends Named<typeof decisionQuestionsSchemaDefinition> {}
export const decisionQuestionsSchema: DecisionQuestionsSchema = decisionQuestionsSchemaDefinition;

/**
 * The reason codes a decision model judge picks from, asked in the verdict's request and read only
 * when the run fails; the pick is stored in the result's `Reason` column (ADR-240).
 */
const decisionReasonsSchemaDefinition = z.object({
  options: z.array(decisionOptionSchema).min(1).max(DECISION_REASONS_MAX),
  askWhen: z.literal("fail").default("fail"),
});
export interface DecisionReasonsSchema extends Named<typeof decisionReasonsSchemaDefinition> {}
export const decisionReasonsSchema: DecisionReasonsSchema = decisionReasonsSchemaDefinition;
export type DecisionReasons = z.infer<typeof decisionReasonsSchema>;

/** An answer of a judge still being written: within the saved limits, maybe with no name yet. */
const draftOptionSchema = z
  .object({
    name: decisionOptionNameSchema,
    description: decisionOptionDescriptionSchema.optional(),
  })
  .strict();
const draftId = { id: true } as const;

/** Whether each id is one of its own and none is one the run itself uses, and why not. */
function questionIdsCheckOf(ids: readonly string[]): JudgeFailOnCheck {
  const reserved = ids.filter((id) =>
    (DECISION_RESERVED_QUESTION_IDS as readonly string[]).includes(id),
  );
  if (reserved.length > 0) {
    return refused(`These question ids are reserved: ${reserved.join(", ")}.`);
  }
  if (new Set(ids).size !== ids.length) return refused("Each question needs its own id.");
  return { kind: "allowed" };
}

/** The id a question of a draft is asked under: its own, else one from its place in the list. */
export function draftQuestionIdOf({ id, at }: { id: string | undefined; at: number }): string {
  return id ?? `question_${at + 1}`;
}

/**
 * The extra questions of a judge still being written, as an estimate takes them: held to every
 * saved limit, but a question may have no id yet and a category any number of answers up to it.
 */
const decisionDraftQuestionsSchemaDefinition = z
  .array(
    z.discriminatedUnion("kind", [
      booleanQuestionSchema.partial(draftId).strict(),
      z
        .object({
          ...scoreQuestionSchema.shape,
          range: decisionScoreRangeSchema
            .refine(
              isAskedOnLevels,
              `A question scores on 2 to ${DECISION_SCORE_LEVELS_MAX} whole levels.`,
            )
            .describe(SCORE_RANGE_WORDS),
        })
        .partial(draftId)
        .strict(),
      z
        .object({
          ...categoryQuestionSchema.shape,
          options: z.array(draftOptionSchema).max(DECISION_OPTIONS_MAX),
        })
        .partial(draftId)
        .strict(),
    ]),
  )
  .max(DECISION_QUESTIONS_MAX)
  .superRefine((questions, context) => {
    const ids = questions.map(({ id }, at) => draftQuestionIdOf({ id, at }));
    const check = questionIdsCheckOf(ids);
    if (check.kind === "refused") context.addIssue({ code: "custom", message: check.message });
  });
export interface DecisionDraftQuestionsSchema extends Named<
  typeof decisionDraftQuestionsSchemaDefinition
> {}
export const decisionDraftQuestionsSchema: DecisionDraftQuestionsSchema =
  decisionDraftQuestionsSchemaDefinition;

/** The reasons of a judge still being written, as an estimate takes them. */
const decisionDraftReasonsSchemaDefinition = z.array(draftOptionSchema).max(DECISION_REASONS_MAX);
export interface DecisionDraftReasonsSchema extends Named<
  typeof decisionDraftReasonsSchemaDefinition
> {}
export const decisionDraftReasonsSchema: DecisionDraftReasonsSchema =
  decisionDraftReasonsSchemaDefinition;

/** The legacy type a deterministic evaluator's config names; also its monitor's check type. */
export const QUERY_EVALUATOR_TYPE = "langwatch/query";
/** Topic clustering: a batch-level specialised evaluator labelling each item's topic (ADR-262). */
export const TOPIC_CLUSTERING_EVALUATOR_TYPE = "langwatch/topic_clustering";
/** Slugs of the evaluators the system creates for its own steps; the evaluator cap skips them. */
export const SYSTEM_EVALUATOR_SLUGS = { topicMove: "topics-from-daily-clustering" } as const;
/** How a deterministic evaluator reads its column: Matched or No match, or a number. */
export const QUERY_RESULT_TYPES = ["matched", "score"] as const;
export const queryResultTypeSchema = z.enum(QUERY_RESULT_TYPES);
export type QueryResultType = z.infer<typeof queryResultTypeSchema>;
/** The column a deterministic evaluator reads when it names none. */
export const QUERY_DEFAULT_COLUMN = "matched";

/**
 * The query engine: the result is a column of the online evaluation's own query, read as
 * Matched or No match (a match fails unless `failOnMatch` is false) or as a score (ADR-247).
 */
const queryEngineSchemaDefinition = z.object({
  kind: z.literal("query"),
  resultType: queryResultTypeSchema.default("matched"),
  column: z.string().trim().min(1).max(200).default(QUERY_DEFAULT_COLUMN),
  failOnMatch: z.boolean().default(true),
});

/** A deterministic evaluator's settings as a REST write sends them: a misspelt key is refused. */
const queryEvaluatorSettingsSchemaDefinition = queryEngineSchemaDefinition
  .omit({ kind: true })
  .strict();
export interface QueryEvaluatorSettingsSchema extends Named<
  typeof queryEvaluatorSettingsSchemaDefinition
> {}
export const queryEvaluatorSettingsSchema: QueryEvaluatorSettingsSchema =
  queryEvaluatorSettingsSchemaDefinition;

/** The most examples one judge carries (ADR-283); one more needs an old one removed first. */
export const JUDGE_EXAMPLES_MAX = 8;
/** The characters one example keeps of what was judged, shared between its variables. */
export const JUDGE_EXAMPLE_TEXT_MAX = 4_000;
/** The characters one example keeps of the person's note. */
export const JUDGE_EXAMPLE_NOTE_MAX = 1_000;

/** The answer a judge should have given: a verdict, a label or a score, by its result type. */
const judgeExpectedAnswerSchemaDefinition = z.object({
  passed: z.boolean().optional(),
  label: z.string().min(1).optional(),
  score: z.number().optional(),
});
export interface JudgeExpectedAnswerSchema extends Named<
  typeof judgeExpectedAnswerSchemaDefinition
> {}
export const judgeExpectedAnswerSchema: JudgeExpectedAnswerSchema =
  judgeExpectedAnswerSchemaDefinition;
export type JudgeExpectedAnswer = z.infer<typeof judgeExpectedAnswerSchema>;

const judgeExampleSchemaDefinition = z.object({
  /** The correction the example was made from; a judge holds each one once. */
  annotationId: z.string().min(1),
  /** The evaluator's variables as they were judged, cut to the length an example keeps. */
  variables: z.record(z.string(), z.string()),
  expected: judgeExpectedAnswerSchema,
  /** Why, in the words of the person who corrected it; empty when they gave none. */
  note: z.string(),
});
export interface JudgeExampleSchema extends Named<typeof judgeExampleSchemaDefinition> {}
export const judgeExampleSchema: JudgeExampleSchema = judgeExampleSchemaDefinition;
export type JudgeExample = z.infer<typeof judgeExampleSchema>;

/** What a save changes of a judge's examples: the ones added, and the corrections taken off. */
const judgeExamplesChangeSchemaDefinition = z.object({
  add: z.array(judgeExampleSchema).max(JUDGE_EXAMPLES_MAX).default([]),
  remove: z.array(z.string().min(1)).max(100).default([]),
});
export interface JudgeExamplesChangeSchema extends Named<
  typeof judgeExamplesChangeSchemaDefinition
> {}
export const judgeExamplesChangeSchema: JudgeExamplesChangeSchema =
  judgeExamplesChangeSchemaDefinition;
export type JudgeExamplesChange = z.infer<typeof judgeExamplesChangeSchema>;

/** The examples a judge holds after a change, and the version that holds them. */
export type JudgeExamplesHeld = { examples: JudgeExample[]; version: number | null };

/** A judge's stored examples; ones this release cannot read are left out, never the engine. */
const judgeExamplesSchemaDefinition = z.array(judgeExampleSchema).optional().catch(undefined);
export interface JudgeExamplesSchema extends Named<typeof judgeExamplesSchemaDefinition> {}
export const judgeExamplesSchema: JudgeExamplesSchema = judgeExamplesSchemaDefinition;

/** The lowest and highest score a judge gives. */
export type JudgeScoreRange = { min: number; max: number };

/** The range a score judge's settings name; an unset bound reads as the judge does, 0 or 1. */
export function judgeScoreRangeOf(settings: unknown): JudgeScoreRange {
  const { min, max } = recordOf(settings);
  return { min: typeof min === "number" ? min : 0, max: typeof max === "number" ? max : 1 };
}

type JudgeAnswers = {
  resultType: "pass_fail" | "score" | "category";
  /** The judge's settings: a category judge's labels, a score judge's range. */
  settings: unknown;
};

/** Whether a judge of this result type can give the expected answer. */
export function isJudgeAnswer({
  expected: { passed, label, score },
  resultType,
  settings,
}: JudgeAnswers & { expected: JudgeExpectedAnswer }): boolean {
  if (resultType === "pass_fail") return passed !== undefined;
  if (resultType === "category") {
    return label !== undefined && judgeCategoryNamesOf(settings).includes(label);
  }
  const { min, max } = judgeScoreRangeOf(settings);
  return score !== undefined && score >= min && score <= max;
}

/** The examples whose answer the judge can still give, as `examples`; nothing when none is left. */
export function keptJudgeExamplesOf({
  examples = [],
  ...judge
}: JudgeAnswers & { examples: readonly JudgeExample[] | undefined }): {
  examples?: JudgeExample[];
} {
  const kept = examples.filter(({ expected }) => isJudgeAnswer({ expected, ...judge }));
  return kept.length > 0 ? { examples: kept } : {};
}

/** The legacy `evaluatorType` of an agent judge, which looks things up first (ADR-293). */
export const AGENT_JUDGE_EVALUATOR_TYPE = "langwatch/agent_judge";

/**
 * What an agent judge may look up, all of it read-only: `spans` reads and searches the spans of
 * the judged trace and its conversation, `lwql` runs a query on the project, `links` opens an
 * address the judged content holds (ADR-293).
 */
export const AGENT_JUDGE_TOOLS = ["spans", "lwql", "links"] as const;
export const agentJudgeToolSchema = z.enum(AGENT_JUDGE_TOOLS);
/** The most model calls of one agent judge run, the verdict's included. */
export const AGENT_JUDGE_MAX_STEPS = 8;
export type AgentJudgeTool = z.infer<typeof agentJudgeToolSchema>;

/** What an agent judge may use when its settings name no tools; an empty list takes them away. */
const AGENT_JUDGE_DEFAULT_TOOLS: AgentJudgeTool[] = ["spans"];

/** The tools a list names, each once and in one order; names there is no tool for are dropped. */
export function agentJudgeToolsOf(names: unknown): AgentJudgeTool[] {
  const listed: unknown[] = Array.isArray(names) ? names : [];
  return AGENT_JUDGE_TOOLS.filter((tool) => listed.includes(tool));
}

const agentEngineSchemaDefinition = z.object({
  kind: z.literal("agent"),
  resultType: evaluatorJudgeResultTypeSchema,
  tools: z.unknown().optional().transform(agentJudgeToolsOf),
  failOn: judgeFailOnSchema.optional(),
});

const agentJudgeCategorySchema = z
  .object({ name: z.string().trim().min(1), description: z.string().default("") })
  .strict();

/** An agent judge's settings as a REST write sends them: a tool there is none of is refused. */
const agentJudgeSettingsSchemaDefinition = z
  .object({
    prompt: z.string().trim().min(1),
    model: z.string().min(1).optional(),
    resultType: evaluatorJudgeResultTypeSchema.default("pass_fail"),
    tools: z.array(agentJudgeToolSchema).default(AGENT_JUDGE_DEFAULT_TOOLS),
    categories: z.array(agentJudgeCategorySchema).min(2).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    max_tokens: z.number().int().positive().optional(),
  })
  .strict();
export interface AgentJudgeSettingsSchema extends Named<
  typeof agentJudgeSettingsSchemaDefinition
> {}
export const agentJudgeSettingsSchema: AgentJudgeSettingsSchema =
  agentJudgeSettingsSchemaDefinition;

/** Unknown keys are dropped, not refused, so an older reader parses what a newer writer adds. */
const evaluatorEngineSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("llm_judge"),
    resultType: evaluatorJudgeResultTypeSchema,
    failOn: judgeFailOnSchema.optional(),
    examples: judgeExamplesSchema,
  }),
  z.object({
    kind: z.literal("decision"),
    resultType: evaluatorJudgeResultTypeSchema,
    failOn: judgeFailOnSchema.optional(),
    questions: decisionQuestionsSchema.optional(),
    reasons: decisionReasonsSchema.optional(),
    examples: judgeExamplesSchema,
  }),
  agentEngineSchemaDefinition,
  z.object({ kind: z.literal("code"), source: evaluatorCodeSourceSchema }),
  queryEngineSchemaDefinition,
  z.object({ kind: z.literal("specialised"), evaluatorType: z.string().min(1) }),
]);
export interface EvaluatorEngineSchema extends Named<typeof evaluatorEngineSchemaDefinition> {}
export const evaluatorEngineSchema: EvaluatorEngineSchema = evaluatorEngineSchemaDefinition;
export type EvaluatorEngine = z.infer<typeof evaluatorEngineSchema>;

/**
 * A stored engine as a read answers it: one this release cannot parse, such as a kind a later
 * release added, reads as none, so the legacy fields decide (rule 5) and the list still answers.
 */
const storedEvaluatorEngineSchemaDefinition = evaluatorEngineSchema
  .nullable()
  .optional()
  .catch(null);
export interface StoredEvaluatorEngineSchema extends Named<
  typeof storedEvaluatorEngineSchemaDefinition
> {}
export const storedEvaluatorEngineSchema: StoredEvaluatorEngineSchema =
  storedEvaluatorEngineSchemaDefinition;

/** The query engine, which reads its result from a column of the query (ADR-247). */
export type EvaluatorQueryEngine = Extract<EvaluatorEngine, { kind: "query" }>;

/** The settings a deterministic evaluator saves; omitted fields take their defaults. */
export const querySettingsSchema = queryEngineSchemaDefinition.omit({ kind: true });

/** The query engine a deterministic evaluator's settings describe; unreadable fields default. */
export function queryEngineOfSettings(settings: unknown): EvaluatorQueryEngine {
  const fields = recordOf(settings);
  const readable = Object.entries(fields).filter(([key, value]) =>
    querySettingsSchema.validate({ [key]: value }),
  );
  return queryEngineSchemaDefinition.parse({ ...Object.fromEntries(readable), kind: "query" });
}

/** The agent engine, whose judge calls read-only tools before its verdict (ADR-293). */
export type EvaluatorAgentEngine = Extract<EvaluatorEngine, { kind: "agent" }>;

/** The agent engine an agent judge's settings describe; an unreadable result is pass or fail. */
export function agentEngineOfSettings(settings: unknown): EvaluatorAgentEngine {
  const { resultType, tools } = recordOf(settings);
  const named = evaluatorJudgeResultTypeSchema.safeParse(resultType);
  return {
    kind: "agent",
    resultType: named.success ? named.data : "pass_fail",
    tools: agentJudgeToolsOf(tools ?? AGENT_JUDGE_DEFAULT_TOOLS),
  };
}

/** A judge engine: the LLM judge or the decision model, which share a result type and answers. */
export type EvaluatorJudgeEngine = Extract<EvaluatorEngine, { kind: "llm_judge" | "decision" }>;

export function isJudgeEngine(engine: EvaluatorEngine): engine is EvaluatorJudgeEngine {
  return engine.kind === "llm_judge" || engine.kind === "decision";
}

/** An engine whose model answers a result type, so its answers can be marked as failing. */
export type EvaluatorVerdictEngine = EvaluatorJudgeEngine | EvaluatorAgentEngine;

export function isVerdictEngine(engine: EvaluatorEngine): engine is EvaluatorVerdictEngine {
  return isJudgeEngine(engine) || engine.kind === "agent";
}

/** The corrected results a judge learns from; none for any engine but a judge. */
export function judgeExamplesOf(engine: EvaluatorEngine | null | undefined): JudgeExample[] {
  return engine && isJudgeEngine(engine) ? (engine.examples ?? []) : [];
}

/** The pass/fail judge's two answers, as `failOn` names them. */
export const PASS_FAIL_ANSWERS = ["true", "false"] as const;

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The category names a judge's settings list, in order, blanks and repeats left out. */
export function judgeCategoryNamesOf(settings: unknown): string[] {
  const categories = recordOf(settings).categories;
  if (!Array.isArray(categories)) return [];
  const names = categories.flatMap((category: unknown) => {
    const name = recordOf(category).name;
    return typeof name === "string" && name.trim().length > 0 ? [name.trim()] : [];
  });
  return [...new Set(names)];
}

/** The answers a judge can give, which `failOn` picks from; a score judge has none. */
export function judgeAnswersOf({
  resultType,
  settings,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: unknown;
}): string[] {
  if (resultType === "pass_fail") return [...PASS_FAIL_ANSWERS];
  if (resultType === "category") return judgeCategoryNamesOf(settings);
  return [];
}

/** The marked answers the judge can still give; none when they would mark every answer. */
export function keptFailOnOf({
  failOn,
  answers,
}: {
  failOn: readonly string[];
  answers: readonly string[];
}): string[] {
  const kept = failOn.filter((answer) => answers.includes(answer));
  return new Set(kept).size === answers.length ? [] : kept;
}

/** Whether a `failOn` list can be saved for a judge, and why not. */
export type JudgeFailOnCheck = { kind: "allowed" } | { kind: "refused"; message: string };

const refused = (message: string): JudgeFailOnCheck => ({ kind: "refused", message });

/** Whether an engine can be a template's, and why not. */
export type TemplateEngineCheck = { kind: "allowed" } | { kind: "refused"; message: string };

/**
 * Whether an engine can be a template's. A workflow evaluator's version pins only the workflow
 * id and runs the workflow's latest version, so a template's code is inline (ADR-242).
 */
export function templateEngineCheckOf(engine: EvaluatorEngine): TemplateEngineCheck {
  if (engine.kind === "code" && engine.source === "workflow") {
    return {
      kind: "refused",
      message:
        "A template's code runs inline. A workflow evaluator runs its workflow's latest version, which a template cannot pin.",
    };
  }
  return { kind: "allowed" };
}

export function judgeFailOnCheckOf({
  resultType,
  settings,
  failOn,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: unknown;
  failOn: readonly string[];
}): JudgeFailOnCheck {
  if (resultType === "score") return refused("A score judge has no answers to mark as failing.");
  const answers = judgeAnswersOf({ resultType, settings });
  const unknown = failOn.filter((answer) => !answers.includes(answer));
  if (unknown.length > 0) {
    return refused(
      `failOn names answers the judge cannot give: ${unknown.join(", ")}. It can answer: ${answers.join(", ")}.`,
    );
  }
  if (failOn.length > 0 && new Set(failOn).size === answers.length) {
    return refused("failOn marks every answer as failing, so the judge could never pass.");
  }
  return { kind: "allowed" };
}

const PROPOSED_ANSWERS_MAX = 20;
const PROPOSED_ANSWER_MAX_LENGTH = 64;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+[`"'*]*([^:`"'*\n]+?)[`"'*]*\s*(?::|\s[-–]\s|$)/;
const ONE_OF = /\b(?:one of|either)\b[:\s]+([^.\n]+)/i;
const QUOTED = /["`“]([^"`”\n]{1,64})["`”]/g;

function cleanAnswers(candidates: readonly string[]): string[] {
  const cleaned = candidates
    .map((candidate) => candidate.trim().replace(/^[`"'*]+|[`"'*.,;:]+$/g, ""))
    .filter((candidate) => candidate.length > 0 && candidate.length <= PROPOSED_ANSWER_MAX_LENGTH);
  return [...new Set(cleaned)].slice(0, PROPOSED_ANSWERS_MAX);
}

/**
 * The answer list a category judge's prompt seems to name, an editor aid only: the editor
 * proposes it, the person keeps or edits it, and the saved categories are what the judge runs.
 * Reads a bullet or numbered list first, then "one of a, b or c", then quoted words.
 */
export function proposeJudgeAnswers({ prompt }: { prompt: string }): string[] {
  const listed = prompt.split("\n").flatMap((line) => {
    const match = LIST_ITEM.exec(line);
    return match?.[1] ? [match[1]] : [];
  });
  if (listed.length >= 2) return cleanAnswers(listed);

  const oneOf = ONE_OF.exec(prompt)?.[1];
  if (oneOf) {
    const named = cleanAnswers(oneOf.split(/,|\bor\b|\band\b|\//i));
    if (named.length >= 2) return named;
  }

  const quoted = [...prompt.matchAll(QUOTED)].flatMap((match) => (match[1] ? [match[1]] : []));
  const answers = cleanAnswers(quoted);
  return answers.length >= 2 ? answers : [];
}

/** A decision model judge's extra questions and reason codes, which no legacy field holds. */
const decisionAsksSchemaDefinition = z.object({
  questions: decisionQuestionsSchema.optional(),
  reasons: decisionReasonsSchema.optional(),
});
export interface DecisionAsksSchema extends Named<typeof decisionAsksSchemaDefinition> {}
export const decisionAsksSchema: DecisionAsksSchema = decisionAsksSchemaDefinition;
export type DecisionAsks = z.infer<typeof decisionAsksSchema>;

/** The extra questions and reason codes an engine asks; none for any engine but decision. */
export function decisionAsksOf(engine: EvaluatorEngine | null | undefined): DecisionAsks {
  if (engine?.kind !== "decision") return {};
  return {
    ...(engine.questions?.length ? { questions: engine.questions } : {}),
    ...(engine.reasons ? { reasons: engine.reasons } : {}),
  };
}

/** Whether a decision model judge's extra questions and reason codes can be saved, and why not. */
export function decisionAsksCheckOf({
  resultType,
  questions,
  reasons,
}: {
  resultType: EvaluatorJudgeResultType;
  questions?: readonly DecisionQuestion[] | undefined;
  reasons?: DecisionReasons | undefined;
}): JudgeFailOnCheck {
  const idsCheck = questionIdsCheckOf((questions ?? []).map(({ id }) => id));
  if (isRefused(idsCheck)) return idsCheck;
  const questionRefusal = (questions ?? []).map(questionCheckOf).find(isRefused);
  if (questionRefusal) return questionRefusal;
  if (!reasons) return { kind: "allowed" };
  if (resultType === "score") {
    return refused("A score judge never fails, so it has no reason to read.");
  }
  const names = reasons.options.map(({ name }) => name);
  if (names.includes(DECISION_OTHER_REASON)) {
    return refused(`"${DECISION_OTHER_REASON}" is always offered; leave it out of the list.`);
  }
  if (new Set(names).size !== names.length) return refused("Each reason needs its own name.");
  return { kind: "allowed" };
}

function isRefused(check: JudgeFailOnCheck): boolean {
  return check.kind === "refused";
}

function questionCheckOf(question: DecisionQuestion): JudgeFailOnCheck {
  if (question.kind === "score") {
    if (!isAskedOnLevels(question.range)) {
      return refused(
        `Question ${question.id} scores on 2 to ${DECISION_SCORE_LEVELS_MAX} whole levels.`,
      );
    }
  }
  if (question.kind === "category") {
    const names = question.options.map(({ name }) => name);
    if (new Set(names).size !== names.length) {
      return refused(`Question ${question.id} names an option twice.`);
    }
  }
  return { kind: "allowed" };
}

const CUT_MARK = " [...] ";

/** A text cut in its middle, so what opens and what closes it are both kept. */
function cutKeepingEnds({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  if (max <= CUT_MARK.length) return text.slice(0, max);
  const room = max - CUT_MARK.length;
  const head = Math.ceil(room / 2);
  return `${text.slice(0, head)}${CUT_MARK}${text.slice(text.length - (room - head))}`;
}

/**
 * The example as a judge keeps it: its variables share the text one example keeps, the shortest
 * first, so a long input never pushes out a short output; blank ones are left out.
 */
export function keptExampleOf(example: JudgeExample): JudgeExample {
  const filled = Object.entries(example.variables).filter(([, text]) => text.trim() !== "");
  const bySize = filled.toSorted(([, a], [, b]) => a.length - b.length);
  const kept = new Map<string, string>();
  let left = JUDGE_EXAMPLE_TEXT_MAX;
  for (const [position, [name, text]] of bySize.entries()) {
    const cut = cutKeepingEnds({ text, max: Math.floor(left / (bySize.length - position)) });
    kept.set(name, cut);
    left -= cut.length;
  }
  return {
    ...example,
    variables: Object.fromEntries(filled.map(([name]) => [name, kept.get(name) ?? ""])),
    note: cutKeepingEnds({ text: example.note.trim(), max: JUDGE_EXAMPLE_NOTE_MAX }),
  };
}

/** What each example adds around its text: headings, separators and the turn that answers it. */
const EXAMPLE_OVERHEAD_BYTES = 256;
const VARIABLE_OVERHEAD_BYTES = 16;

function escapedBytesOf(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length;
}

/**
 * The most bytes the examples add to one judge call, for its price. The judge reads the newest that
 * fit in a quarter of its room, so the call itself can carry less and never more.
 */
export function judgeExamplesBytesOf(examples: readonly JudgeExample[]): number {
  return examples.reduce((bytes, { variables, expected, note }) => {
    const judged = Object.entries(variables).reduce(
      (sum, [name, text]) =>
        sum + escapedBytesOf(name) + escapedBytesOf(text) + VARIABLE_OVERHEAD_BYTES,
      0,
    );
    const answered = escapedBytesOf(note) + escapedBytesOf(String(expected.label ?? ""));
    return bytes + judged + answered + EXAMPLE_OVERHEAD_BYTES;
  }, 0);
}
