/**
 * What a decision model judge asks, as its estimate names it, so a call is priced from the same
 * questions it sends (ADR-243). The editor, a backfill and the defaults read build it here.
 */
import type {
  DecisionQuestion,
  DecisionReasons,
  EvaluatorJudgeResultType,
} from "@langwatch/evaluator-contract";

import type { OnlineEvaluationEstimateEngine } from "./evaluation-trpc.schemas.ts";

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
  return {
    questions: 1 + questions.length + (reasons ? 1 : 0),
    resultType,
    ...(resultType === "score" && isNumber(min) && isNumber(max) ? { range: { min, max } } : {}),
    ...(resultType === "category" ? { categories: categoriesOf(categories) } : {}),
    ...(questions.length > 0 ? { extraQuestions: [...questions] } : {}),
    ...(reasons ? { reasons: reasons.options } : {}),
  };
}
