/**
 * How a person's review reads a result: which part of its answer they correct, whether the judge
 * can learn from it, and how a batch counts (ADR-283).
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

/** The parts of the answer a correction can name, the judge's own result type first. */
export function answerKindsOf({
  answer,
  judge,
}: {
  answer: ReviewedAnswer;
  judge: ReviewedJudge;
}): ReviewAnswerKind[] {
  const given: Record<ReviewAnswerKind, boolean> = {
    pass_fail: answer.passed !== null,
    category: answer.label !== null,
    score: answer.score !== null,
  };
  const own = judge.kind === "judge" ? judge.engine.resultType : null;
  return (["pass_fail", "category", "score"] as const)
    .filter((kind) => given[kind])
    .toSorted((left, right) => Number(right === own) - Number(left === own));
}

export type CorrectionReading =
  | Readonly<{ kind: "kept"; correction: AnnotationCorrection }>
  | Readonly<{ kind: "refused"; message: string }>;

const refusedCorrection = (message: string): CorrectionReading => ({ kind: "refused", message });

/** The correction as kept, the one field the result's kind names, or why it corrects nothing. */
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
}): CorrectionReading {
  const field = ({ pass_fail: "passed", category: "label", score: "score" } as const)[kind];
  const corrected = correction[field];
  if (corrected === undefined)
    return refusedCorrection(`This result is corrected by its ${field}.`);
  if (corrected === answer[field]) {
    return refusedCorrection(`The result already answered ${String(corrected)}.`);
  }
  if (kind === "category" && labels.length > 0 && !labels.includes(String(corrected))) {
    return refusedCorrection(`The judge cannot answer "${String(corrected)}".`);
  }
  return { kind: "kept", correction: { [field]: corrected } };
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
export function exampleVariablesOf(
  inputs: Readonly<Record<string, unknown>>,
): Record<string, string> {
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
