/**
 * How a person's review reads a result: which part of its answer they correct, whether the judge
 * can learn from it, and how a batch counts (ADR-281).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { AnnotationCorrection } from "@langwatch/annotation-contract";
import {
  REVIEW_BATCH_REQUIRED,
  type ReviewAnswerKind,
  type ReviewCounts,
  type ReviewedAnswer,
  type ReviewExampleRoom,
} from "@langwatch/evaluation-contract";
import {
  isJudgeEngine,
  JUDGE_EXAMPLES_MAX,
  judgeAnswersOf,
  judgeExamplesOf,
  judgeSettingsOfConfig,
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorJudgeEngine,
} from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

/** The judge an online evaluation runs, or that its evaluator is no judge. */
export type ReviewedJudge =
  | Readonly<{ kind: "judge"; engine: EvaluatorJudgeEngine; labels: string[] }>
  | Readonly<{ kind: "no_judge" }>;

const NO_JUDGE: ReviewedJudge = { kind: "no_judge" };

export function reviewedJudgeOf(evaluator: Evaluator | null | undefined): ReviewedJudge {
  if (!evaluator) return NO_JUDGE;
  const { type, config, engine } = evaluator;
  const read = readEvaluatorEngine({ type, config, engine, isDecisionModel: isDecisionModelId });
  if (read.kind !== "engine" || !isJudgeEngine(read.engine)) return NO_JUDGE;
  const { resultType } = read.engine;
  const settings = judgeSettingsOfConfig({ resultType, config });
  const labels = resultType === "category" ? judgeAnswersOf({ resultType, settings }) : [];
  return { kind: "judge", engine: read.engine, labels };
}

/** The part of the answer a correction names: the judge's result type, else what it answered. */
export function answerKindOf({
  answer,
  judge,
}: {
  answer: ReviewedAnswer;
  judge: ReviewedJudge;
}): ReviewAnswerKind | null {
  const given: Record<ReviewAnswerKind, boolean> = {
    pass_fail: answer.passed !== null,
    category: answer.label !== null,
    score: answer.score !== null,
  };
  if (judge.kind === "judge" && given[judge.engine.resultType]) return judge.engine.resultType;
  return (["pass_fail", "category", "score"] as const).find((kind) => given[kind]) ?? null;
}

function refusedCorrection(message: string): ValidationError {
  return new ValidationError(message, { meta: { fieldErrors: { correction: [message] } } });
}

/** The correction as kept: the one field the result's kind names, never the answer it gave. */
export function correctionOfResult({
  correction,
  kind,
  labels,
  answer,
}: {
  correction: AnnotationCorrection;
  kind: ReviewAnswerKind;
  labels: readonly string[];
  answer: ReviewedAnswer;
}): AnnotationCorrection {
  const field = ({ pass_fail: "passed", category: "label", score: "score" } as const)[kind];
  const corrected = correction[field];
  if (corrected === undefined) throw refusedCorrection(`This result is corrected by its ${field}.`);
  if (corrected === answer[field]) {
    throw refusedCorrection(`The result already answered ${String(corrected)}.`);
  }
  if (kind === "category" && labels.length > 0 && !labels.includes(String(corrected))) {
    throw refusedCorrection(`The judge cannot answer "${String(corrected)}".`);
  }
  return { [field]: corrected };
}

/** Whether the judge has room for the correction's example; one it already holds is replaced. */
export function exampleRoomOf({
  judge,
  annotationId,
}: {
  judge: ReviewedJudge;
  annotationId: string | undefined;
}): ReviewExampleRoom {
  if (judge.kind === "no_judge") return { kind: "unavailable" };
  const examples = judgeExamplesOf(judge.engine);
  const holdsIt = examples.some((example) => example.annotationId === annotationId);
  const [held, max] = [examples.length, JUDGE_EXAMPLES_MAX];
  return holdsIt || held < max ? { kind: "available", held, max } : { kind: "full", max };
}

/** What was judged as an example keeps it: each variable with text, as text. */
export function exampleVariablesOf(inputs: Readonly<Record<string, unknown>>) {
  const texts = Object.entries(inputs).flatMap(([name, value]): [string, string][] => {
    if (value === null || value === undefined) return [];
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.trim() === "" ? [] : [[name, text]];
  });
  return Object.fromEntries(texts);
}

export function reviewCountsOf({
  items,
  reviews,
}: {
  items: readonly { evaluationId: string }[];
  reviews: Readonly<Record<string, { outcome: "agreed" | "corrected" }>>;
}): ReviewCounts {
  const outcomes = items.flatMap(({ evaluationId }) => reviews[evaluationId]?.outcome ?? []);
  const agreed = outcomes.filter((outcome) => outcome === "agreed").length;
  return {
    size: items.length,
    reviewed: outcomes.length,
    agreed,
    corrected: outcomes.length - agreed,
    required: Math.min(REVIEW_BATCH_REQUIRED, items.length),
  };
}
