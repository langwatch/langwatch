/**
 * Evaluator templates: code files LangWatch ships, each an id, a version, the question it
 * answers, the level and query it reads and how it judges. A copy records the template's id and
 * version and is never re-synced. Pure. ADR-265.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { codeEvaluatorOutputFields } from "./code-evaluator.ts";
import {
  QUERY_EVALUATOR_TYPE,
  evaluatorJudgeResultTypeSchema,
  queryResultTypeSchema,
  type DecisionAsks,
  type EvaluatorJudgeResultType,
} from "./evaluator-engine.ts";

/** The use cases the gallery groups templates under. */
export const EVALUATOR_TEMPLATE_USE_CASES = [
  "support",
  "voice",
  "knowledge",
  "copilot",
  "financial",
  "workflow",
  "coding",
  "sales",
] as const;
export const evaluatorTemplateUseCaseSchema = z.enum(EVALUATOR_TEMPLATE_USE_CASES);
export type EvaluatorTemplateUseCase = z.infer<typeof evaluatorTemplateUseCaseSchema>;

/** The slot a template's query names a span with, filled before it is saved. */
export const EVALUATOR_TEMPLATE_SPAN_SLOT = "{{slot:span}}";

const templateIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,63}$/, "A template id is lowercase letters, digits and dashes.");

/** A template's id and version, as an evaluator made from it records them. */
const evaluatorTemplateRefSchemaDefinition = z
  .object({ id: templateIdSchema, version: z.number().int().positive() })
  .strict();
export interface EvaluatorTemplateRefSchema extends Named<
  typeof evaluatorTemplateRefSchemaDefinition
> {}
export const evaluatorTemplateRefSchema: EvaluatorTemplateRefSchema =
  evaluatorTemplateRefSchemaDefinition;
export type EvaluatorTemplateRef = z.infer<typeof evaluatorTemplateRefSchema>;

const templateCategorySchema = z
  .object({ name: z.string().min(1).max(64), description: z.string().max(500) })
  .strict();

/** How a template judges: an LLM judge, a decision model question, code or the query itself. */
const evaluatorTemplateJudgeSchemaDefinition = z.discriminatedUnion("engine", [
  z
    .object({
      engine: z.literal("llm_judge"),
      resultType: evaluatorJudgeResultTypeSchema,
      prompt: z.string().min(1),
      categories: z.array(templateCategorySchema).optional(),
      failOn: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  z
    .object({
      engine: z.literal("decision"),
      resultType: evaluatorJudgeResultTypeSchema,
      prompt: z.string().min(1),
      categories: z.array(templateCategorySchema).optional(),
      failOn: z.array(z.string().min(1)).optional(),
      /** The reason codes asked when a run fails (ADR-240). */
      reasons: z.array(z.string().min(1).max(64)).max(12).optional(),
    })
    .strict(),
  z.object({ engine: z.literal("code"), code: z.string().min(1) }).strict(),
  z
    .object({
      engine: z.literal("query"),
      resultType: queryResultTypeSchema,
      column: z.string().min(1),
      failOnMatch: z.boolean(),
    })
    .strict(),
]);
export interface EvaluatorTemplateJudgeSchema extends Named<
  typeof evaluatorTemplateJudgeSchemaDefinition
> {}
export const evaluatorTemplateJudgeSchema: EvaluatorTemplateJudgeSchema =
  evaluatorTemplateJudgeSchemaDefinition;
export type EvaluatorTemplateJudge = z.infer<typeof evaluatorTemplateJudgeSchema>;

const evaluatorTemplateSchemaDefinition = z
  .object({
    id: templateIdSchema,
    version: z.number().int().positive(),
    name: z.string().min(1).max(80),
    /** The one question the template answers, as the gallery card shows it. */
    question: z.string().min(1).max(300),
    level: z.enum(["trace", "conversation"]),
    useCases: z.array(evaluatorTemplateUseCaseSchema),
    /** Listed in the gallery's Security section too. */
    security: z.boolean(),
    /** Words people search for that the name and question do not say: hallucination, PII. */
    searchWords: z.array(z.string().min(1).max(40)).max(30),
    /** The LangWatchQL statement; a span the template names is the span slot. */
    query: z.string().min(1),
    /** What the span slot needs, when the query holds it. */
    span: z
      .object({ kind: z.literal("tool"), example: z.string().min(1) })
      .strict()
      .nullable(),
    judge: evaluatorTemplateJudgeSchema,
  })
  .strict();
export interface EvaluatorTemplateSchema extends Named<typeof evaluatorTemplateSchemaDefinition> {}
export const evaluatorTemplateSchema: EvaluatorTemplateSchema = evaluatorTemplateSchemaDefinition;
export type EvaluatorTemplate = z.infer<typeof evaluatorTemplateSchema>;

/** The names a statement selects with `AS`, in order: the variables a judge may read. */
export function templateVariablesOf(query: string): string[] {
  return [...query.matchAll(/\bAS\s+([a-z_][a-z0-9_]*)/gi)].map((match) => match[1] ?? "");
}

/** Whether the template's query names a span the caller has to pick. */
export function templateNeedsSpan(template: Pick<EvaluatorTemplate, "query">): boolean {
  return template.query.includes(EVALUATOR_TEMPLATE_SPAN_SLOT);
}

/** A span name as a LangWatchQL single-quoted literal's body. */
function quotedBody(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

/** The template's query with the span slot filled, or `needs_span` when none was given. */
export type FilledTemplateQuery =
  | Readonly<{ kind: "filled"; query: string }>
  | Readonly<{ kind: "needs_span" }>;

export function fillTemplateQuery({
  template,
  span,
}: {
  template: Pick<EvaluatorTemplate, "query">;
  span?: string | null | undefined;
}): FilledTemplateQuery {
  if (!templateNeedsSpan(template)) return { kind: "filled", query: template.query };
  const name = span?.trim();
  if (!name) return { kind: "needs_span" };
  const query = template.query.replaceAll(EVALUATOR_TEMPLATE_SPAN_SLOT, () => quotedBody(name));
  return { kind: "filled", query };
}

/** The models a template's judge runs on when it is turned on. */
export type TemplateJudgeModels = Readonly<{ llmJudge: string; decision: string }>;

/** The evaluator fields a template writes, as the online evaluation editor writes them. */
export type TemplateEvaluatorWrite = Readonly<{
  type: "evaluator" | "code";
  config: Record<string, unknown>;
  failOn: string[] | null;
  decisionAsks: DecisionAsks | null;
  /** The legacy type the online evaluation's check type names; code names its evaluator id. */
  evaluatorType: string;
}>;

const LEGACY_JUDGE_TYPES: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail: "langevals/llm_boolean",
  score: "langevals/llm_score",
  category: "langevals/llm_category",
};

/** The evaluator fields a template writes, on the models given. */
export function templateEvaluatorWriteOf({
  template,
  models,
}: {
  template: Pick<EvaluatorTemplate, "query" | "judge">;
  models: TemplateJudgeModels;
}): TemplateEvaluatorWrite {
  const { judge } = template;
  if (judge.engine === "code") {
    return {
      type: "code",
      config: {
        code: judge.code,
        inputs: templateVariablesOf(template.query).map((identifier) => ({
          identifier,
          type: "str",
        })),
        outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })),
      },
      failOn: null,
      decisionAsks: null,
      evaluatorType: "code",
    };
  }
  if (judge.engine === "query") {
    const settings = {
      resultType: judge.resultType,
      column: judge.column,
      failOnMatch: judge.failOnMatch,
    };
    return {
      type: "evaluator",
      config: { evaluatorType: QUERY_EVALUATOR_TYPE, settings },
      failOn: null,
      decisionAsks: null,
      evaluatorType: QUERY_EVALUATOR_TYPE,
    };
  }
  const evaluatorType = LEGACY_JUDGE_TYPES[judge.resultType];
  const settings = {
    model: judge.engine === "decision" ? models.decision : models.llmJudge,
    prompt: judge.prompt,
    ...(judge.resultType === "category" ? { categories: judge.categories ?? [] } : {}),
  };
  const reasons = judge.engine === "decision" ? (judge.reasons ?? []) : [];
  return {
    type: "evaluator",
    config: { evaluatorType, settings },
    failOn: judge.resultType === "score" ? null : (judge.failOn ?? ["false"]),
    decisionAsks:
      reasons.length > 0
        ? {
            reasons: {
              options: reasons.map((name) => ({ name, description: "" })),
              askWhen: "fail",
            },
          }
        : null,
    evaluatorType,
  };
}
