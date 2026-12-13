/**
 * A decision model judge's extra questions and reason codes, asked in its verdict's request
 * (ADR-240): their answers go to the details, and the reason is carried to the outcome, which
 * records it only when the run fails.
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import {
  DECISION_OTHER_REASON,
  decisionAsksOf,
  type DecisionQuestion,
  type EvaluatorEngine,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type {
  InstantEvalJudgement,
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";

/** The reason question's id; the verdict question is `judge`. */
export const DECISION_REASON_QUESTION_ID = "reason";

const OTHER_REASON_DESCRIPTION = "None of the reasons above fits.";

/** A result carrying the reason a decision model judge picked, read by the outcome. */
export type DecisionJudgedResult = SingleEvaluationResult & { reason?: string };

/**
 * What a decision model judge asks beside its verdict question: its own questions in order, then
 * the reason question. None for any other engine, or one with no questions and no reasons.
 */
export function decisionExtraQuestionsOf({
  engine,
  verdictInstructions,
}: {
  engine: EvaluatorEngine | null | undefined;
  verdictInstructions: string;
}): InstantEvalQuestion[] {
  const { questions = [], reasons } = decisionAsksOf(engine);
  const asked = questions.map(instantEvalQuestionOf);
  if (!reasons) return asked;
  const options = [
    ...reasons.options,
    { name: DECISION_OTHER_REASON, description: OTHER_REASON_DESCRIPTION },
  ];
  const instructions = `Assume the text fails this check, and pick the reason that fits it best.\n\nThe check: ${verdictInstructions}`;
  return [...asked, { id: DECISION_REASON_QUESTION_ID, kind: "category", instructions, options }];
}

function instantEvalQuestionOf(question: DecisionQuestion): InstantEvalQuestion {
  switch (question.kind) {
    case "boolean":
      return { id: question.id, kind: "boolean", instructions: question.instructions };
    case "score":
      return { ...question, range: { ...question.range } };
    case "category":
      return { ...question, options: question.options.map((option) => ({ ...option })) };
  }
}

/**
 * The extra answers on a processed result: one details line per extra question, and the reason
 * the judge picked for the outcome to read. Any other result is returned as it is.
 */
export function withDecisionAnswers({
  result,
  extraQuestions,
  judgement,
}: {
  result: SingleEvaluationResult;
  extraQuestions: readonly InstantEvalQuestion[];
  judgement: Pick<InstantEvalJudgement, "verdicts">;
}): DecisionJudgedResult {
  if (result.status !== "processed" || extraQuestions.length === 0) return result;
  const verdictOf = (id: string) => judgement.verdicts.find(({ questionId }) => questionId === id);
  const lines = extraQuestions.flatMap((question) => {
    if (question.id === DECISION_REASON_QUESTION_ID) return [];
    const verdict = verdictOf(question.id);
    return [`${question.id}: ${verdict ? answerLineOf(verdict) : "no answer"}`];
  });
  const reason = verdictOf(DECISION_REASON_QUESTION_ID)?.label;
  const details = [result.details, ...lines].filter(Boolean).join("\n");
  return {
    ...result,
    ...(details ? { details } : {}),
    ...(reason === undefined ? {} : { reason }),
  };
}

function answerLineOf(verdict: InstantEvalVerdict): string {
  if (verdict.probability !== undefined) {
    const answer = verdict.probability >= 0.5;
    const confidence = answer ? verdict.probability : 1 - verdict.probability;
    return `${String(answer)}, ${percent(confidence)} confident`;
  }
  if (verdict.score !== undefined) return String(Math.round(verdict.score * 100) / 100);
  if (verdict.label !== undefined) {
    const confidence = verdict.probabilities?.[verdict.label];
    const suffix = confidence === undefined ? "" : `, ${percent(confidence)} confident`;
    return `${verdict.label}${suffix}`;
  }
  return "no answer";
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** The reason a decision model judge picked, carried on its result; empty on any other. */
export function decisionReasonFieldOf(result: SingleEvaluationResult): { reason?: string } {
  const { reason } = result as DecisionJudgedResult;
  return result.status === "processed" && typeof reason === "string" ? { reason } : {};
}
