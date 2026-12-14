/**
 * The System One wire on LangWatch models: a request's questions read into judge questions, and
 * the judge's verdicts written back. Spec: specs/ai-gateway/systemone-langwatch-models.feature.
 */
import type {
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

const systemOneQuestionSchema = z.discriminatedUnion("kind", [
  z.object({ id: z.string().min(1), kind: z.literal("yes_no"), question: z.string().min(1) }),
  z.object({
    id: z.string().min(1),
    kind: z.literal("score"),
    question: z.string().min(1),
    min: z.number(),
    max: z.number(),
  }),
  z.object({
    id: z.string().min(1),
    kind: z.literal("category"),
    question: z.string().min(1),
    categories: z.array(z.string().min(1)).min(2),
  }),
]);
export type SystemOneQuestion = z.infer<typeof systemOneQuestionSchema>;

export const systemOneSchema = z.object({
  model: z.string().min(1),
  text: z.string().min(1),
  questions: z.array(systemOneQuestionSchema).min(1),
  stream: z.boolean().optional(),
});

const unboundedScoreQuestionSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("score"),
  min: z.number().optional(),
  max: z.number().optional(),
});

/** The ids of the score questions missing `min` or `max`, so a refusal can name them. */
export function findUnboundedScoreQuestions(payload: unknown): string[] {
  const questions = z.object({ questions: z.array(z.unknown()) }).safeParse(payload);
  if (!questions.success) return [];
  return questions.data.questions.flatMap((question) => {
    const score = unboundedScoreQuestionSchema.safeParse(question);
    const unbounded =
      score.success && (score.data.min === undefined || score.data.max === undefined);
    return unbounded ? [score.data.id] : [];
  });
}

export function judgeQuestionOf(question: SystemOneQuestion): InstantEvalQuestion {
  switch (question.kind) {
    case "yes_no":
      return { id: question.id, kind: "boolean", instructions: question.question };
    case "score":
      return {
        id: question.id,
        kind: "score",
        instructions: question.question,
        range: { min: question.min, max: question.max },
      };
    case "category":
      return {
        id: question.id,
        kind: "category",
        instructions: question.question,
        options: question.categories.map((name) => ({ name, description: name })),
      };
  }
}

/** A judge verdict on the System One wire: its question id as `id`. */
export function verdictWireOf({
  questionId,
  ...answer
}: InstantEvalVerdict): Record<string, unknown> {
  return { id: questionId, ...answer };
}
