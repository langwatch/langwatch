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

/** Unknown keys are dropped, not refused, so an older reader parses what a newer writer adds. */
const evaluatorEngineSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("llm_judge"),
    resultType: evaluatorJudgeResultTypeSchema,
    failOn: judgeFailOnSchema.optional(),
  }),
  z.object({
    kind: z.literal("decision"),
    resultType: evaluatorJudgeResultTypeSchema,
    failOn: judgeFailOnSchema.optional(),
  }),
  z.object({ kind: z.literal("agent"), resultType: evaluatorJudgeResultTypeSchema }),
  z.object({ kind: z.literal("code"), source: evaluatorCodeSourceSchema }),
  z.object({ kind: z.literal("query") }),
  z.object({ kind: z.literal("specialised"), evaluatorType: z.string().min(1) }),
]);
export interface EvaluatorEngineSchema extends Named<typeof evaluatorEngineSchemaDefinition> {}
export const evaluatorEngineSchema: EvaluatorEngineSchema = evaluatorEngineSchemaDefinition;
export type EvaluatorEngine = z.infer<typeof evaluatorEngineSchema>;

/** A judge engine: the LLM judge or the decision model, which share a result type and answers. */
export type EvaluatorJudgeEngine = Extract<EvaluatorEngine, { kind: "llm_judge" | "decision" }>;

export function isJudgeEngine(engine: EvaluatorEngine): engine is EvaluatorJudgeEngine {
  return engine.kind === "llm_judge" || engine.kind === "decision";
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
