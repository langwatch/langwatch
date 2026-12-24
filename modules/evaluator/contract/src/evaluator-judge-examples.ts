import type { Named } from "@langwatch/module";
/**
 * The results people corrected that a judge learns from: each is kept on the judge's engine as a
 * copy of what was judged and the answer it should have given.
 * @see dev/docs/adr/283-judge-corrections-and-review-batches.md
 */
import { z } from "zod";

/** The most examples one judge carries; one more needs an old one removed first. */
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

/** The examples a judge holds after a change, and the version that holds them. */
export type JudgeExamplesHeld = { examples: JudgeExample[]; version: number | null };

/** A judge's stored examples; ones this release cannot read are left out, never the engine. */
const judgeExamplesSchemaDefinition = z.array(judgeExampleSchema).optional().catch(undefined);
export interface JudgeExamplesSchema extends Named<typeof judgeExamplesSchemaDefinition> {}
export const judgeExamplesSchema: JudgeExamplesSchema = judgeExamplesSchemaDefinition;

type JudgeAnswers = {
  resultType: "pass_fail" | "score" | "category";
  /** The answers the judge can give; read for a category judge alone. */
  answers: readonly string[];
};

/** Whether a judge of this result type can give the expected answer. */
export function isJudgeAnswer({
  expected,
  resultType,
  answers,
}: JudgeAnswers & { expected: JudgeExpectedAnswer }): boolean {
  if (resultType === "pass_fail") return expected.passed !== undefined;
  if (resultType === "score") return expected.score !== undefined;
  return expected.label !== undefined && answers.includes(expected.label);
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
