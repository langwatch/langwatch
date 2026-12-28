/**
 * The System One wire on LangWatch models: a body checked into judge questions before any charge,
 * and the hosted model it names. Spec: specs/ai-gateway/systemone-langwatch-models.feature.
 */
import type {
  InstantEvalJudgeRouting,
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import {
  findLangWatchHostedModel,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

/** Evals sends each question to the router on its own, so one call asks at most this many. */
export const EVALS_MAX_QUESTIONS = 20;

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

const systemOneSchema = z.object({
  model: z.string().min(1),
  text: z.string().min(1),
  questions: z.array(systemOneQuestionSchema).min(1),
  stream: z.boolean().optional(),
});

/** A LangWatch model that answers questions about a text on the gateway: Instant or Evals. */
export type QuestionModel = LangWatchHostedModel & { job: "instant" | "evals" };

export function findQuestionModel(requested: string): QuestionModel | undefined {
  const model = findLangWatchHostedModel(requested);
  if (!model?.offeredOnGateway || (model.job !== "instant" && model.job !== "evals"))
    return undefined;
  return { ...model, job: model.job };
}

/** How a routed call was answered, in neutral words: never a backend's or a model's name. */
export type AnsweredRoute = Readonly<{ escalated: boolean; fallback: boolean }>;

/** A fallback flag, also under a merged judgement's kind prefix (`score:fallback:a->b`). */
const FALLBACK_FLAG = /(^|:)fallback:/;

/**
 * `escalated` when an LLM leg supplied a returned verdict, `fallback` when a backup leg answered.
 * Not the router's escalation count: a gate's hard branch counts 0, a second decision step 1.
 */
export function answeredRouteOf(routing: InstantEvalJudgeRouting | undefined): AnsweredRoute {
  return {
    escalated: routing?.isLlmAnswered === true,
    fallback: routing?.flags.some((flag) => FALLBACK_FLAG.test(flag)) ?? false,
  };
}

/**
 * The x-langwatch-route header: `llm` for Evals; for Instant `decision` when no LLM answered,
 * `escalated` when an LLM answered, `fallback` when a backup answered.
 */
export function routeHeaderOf({
  model,
  answered = { escalated: false, fallback: false },
}: {
  model: QuestionModel;
  answered?: AnsweredRoute;
}): string {
  if (model.job !== "instant") return "llm";
  if (answered.fallback) return "fallback";
  return answered.escalated ? "escalated" : "decision";
}

export type CheckedSystemOne =
  | Readonly<{ outcome: "refused"; refusal: Readonly<{ code: string; message: string }> }>
  | Readonly<{
      outcome: "valid";
      model: QuestionModel;
      text: string;
      questions: readonly SystemOneQuestion[];
    }>;

const unboundedScoreQuestionSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("score"),
  min: z.number().optional(),
  max: z.number().optional(),
});

/** The ids of the score questions missing `min` or `max`, so a refusal can name them. */
function findUnboundedScoreQuestions(payload: unknown): string[] {
  const questions = z.object({ questions: z.array(z.unknown()) }).safeParse(payload);
  if (!questions.success) return [];
  return questions.data.questions.flatMap((question) => {
    const score = unboundedScoreQuestionSchema.safeParse(question);
    const unbounded =
      score.success && (score.data.min === undefined || score.data.max === undefined);
    return unbounded ? [score.data.id] : [];
  });
}

/** A System One body the judge may be asked, or the 400 that refuses it before any charge. */
export function checkSystemOne(payload: unknown): CheckedSystemOne {
  const invalid = (code: string, message: string): CheckedSystemOne => ({
    outcome: "refused",
    refusal: { code, message },
  });
  const [unbounded] = findUnboundedScoreQuestions(payload);
  if (unbounded !== undefined) {
    return invalid("invalid_request", `score question "${unbounded}" needs min and max`);
  }
  const parsed = systemOneSchema.safeParse(payload);
  if (!parsed.success)
    return invalid("invalid_request", "a System One call needs a text and its questions");
  const { model: requested, text, questions, stream } = parsed.data;
  if (stream) return invalid("operation_unsupported", "System One does not stream");
  const model = findQuestionModel(requested);
  if (!model) return invalid("model_not_allowed", `${requested} does not answer System One`);
  if (model.job === "evals" && questions.length > EVALS_MAX_QUESTIONS) {
    return invalid("invalid_request", `Evals answers at most ${EVALS_MAX_QUESTIONS} questions`);
  }
  if (questions.some((question) => question.kind === "score" && question.min >= question.max)) {
    return invalid("invalid_request", "a score question's min must be below its max");
  }
  return { outcome: "valid", model, text, questions };
}

/** A System One question as the judge asks it. */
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
