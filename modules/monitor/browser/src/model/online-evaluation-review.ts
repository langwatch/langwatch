/**
 * How the Review tab reads: the agreement number, a batch's progress and each result's review.
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import {
  describeAnnotationCorrection,
  describeAnnotationRemark,
} from "@langwatch/annotation-contract";
import {
  type EvaluationInputs,
  evaluationInputsPreviewSchema,
  type EvaluationReviews,
  readStoredEvaluationInputs,
  REVIEW_BATCH_REQUIRED,
  type ReviewBatch,
  type ReviewBatchSummary,
  type ReviewCounts,
  type ReviewedAnswer,
  type ReviewResult,
} from "@langwatch/evaluation-contract";

import { formatScore } from "./online-evaluation-results-words.ts";

export type ReviewItem = ReviewBatch["items"][number];

export function agreementWordsOf({ agreed, reviewed }: ReviewCounts): string {
  return `Agrees with your reviews: ${agreed} of ${reviewed}`;
}

export function disagreementWordsOf({ corrected }: ReviewCounts): string {
  if (corrected === 0) return "No disagreements";
  return corrected === 1 ? "1 disagreement" : `${corrected} disagreements`;
}

/** How far a batch is, and how much is left before it can finish. */
export function progressWordsOf({ reviewed, size, required }: ReviewCounts): string {
  const left = required - reviewed;
  const done = `${reviewed} of ${size} reviewed.`;
  return left > 0 ? `${done} ${left} more before you can finish.` : `${done} You can finish now.`;
}

/** Why a batch holds few results: it samples one version, and that one judged little so far. */
export function smallBatchWordsOf({
  size,
  evaluatorVersion,
}: Pick<ReviewBatch, "size" | "evaluatorVersion">): string {
  if (evaluatorVersion === null || size >= REVIEW_BATCH_REQUIRED) return "";
  const results = size === 1 ? "1 result" : `${size} results`;
  return `Version ${evaluatorVersion} of the judge had only ${results} to review.`;
}

/** Which version it reviewed and who did: "Version 3, by Ann and Ben". */
export function batchFactsOf({
  evaluatorVersion,
  people,
}: Pick<ReviewBatchSummary, "evaluatorVersion" | "people">): string {
  const names = new Intl.ListFormat("en-GB").format(people);
  const version = evaluatorVersion === null ? [] : [`Version ${evaluatorVersion}`];
  return [...version, ...(names ? [`by ${names}`] : [])].join(", ");
}

/** Whether a person may agree: it has no review yet, or they take back their own correction. */
export function canAgreeWith({ review }: ReviewItem): boolean {
  return review === null || (review.outcome === "corrected" && review.isOwn);
}

/** The person's own correction of the opened result, and what agreeing does to it. */
export function ownCorrectionWordsOf({ correction }: Pick<ReviewResult, "correction">): string {
  if (!correction) return "";
  const { note, isExample } = correction;
  const remark = describeAnnotationRemark({ comment: note, correction: correction.correction });
  const deleted = isExample ? "it and the example made from it" : "it";
  return `You corrected this result: ${remark.replace(/\.$/, "")}. Agree deletes ${deleted}.`;
}

export function reviewWordsOf({ review }: ReviewItem): string {
  if (!review) return "Not reviewed";
  const outcome = review.outcome === "agreed" ? "Agreed" : "Corrected";
  return review.by ? `${outcome} by ${review.by}` : outcome;
}

export function answerBadgeOf({ passed, label, score }: ReviewedAnswer): {
  text: string;
  palette: "green" | "red" | "gray" | "blue";
} {
  if (passed !== null) {
    const verdict = passed ? "Pass" : "Fail";
    const text = label === null ? verdict : `${verdict}: ${label}`;
    return { text, palette: passed ? "green" : "red" };
  }
  if (label !== null) return { text: label, palette: "gray" };
  return { text: score === null ? "Judged" : formatScore(score), palette: "blue" };
}

/** The result to review after one: the next that has no review, from the top again at the end. */
export function nextToReviewOf({
  items,
  after,
}: {
  items: readonly ReviewItem[];
  after: string | null;
}): string | null {
  const at = items.findIndex(({ evaluationId }) => evaluationId === after);
  const inTurn = [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0))];
  return inTurn.find(({ review }) => review === null)?.evaluationId ?? null;
}

export type JudgedText = Readonly<{ name: string; text: string }>;

/** What the judge read, one text per variable; a preview when it was too large to keep whole. */
export function judgedTextsOf(inputs: EvaluationInputs | undefined): JudgedText[] {
  if (!inputs) return [];
  const answered = evaluationInputsPreviewSchema.safeParse(inputs);
  const stored = answered.success ? null : readStoredEvaluationInputs(inputs);
  const preview = answered.data ?? (stored?.kind === "preview" ? stored.preview : null);
  if (preview) return [{ name: "Preview", text: preview.preview }];
  if (stored?.kind !== "inputs") return [];
  return Object.entries(stored.inputs).flatMap(([name, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text ? [{ name, text }] : [];
  });
}

/** Why the listed examples are not in use yet, while a deploy label holds an older version. */
export function heldExamplesWordsOf({
  examplesVersion,
  runningVersion,
  heldOnLabel,
}: Pick<EvaluationReviews, "examplesVersion" | "runningVersion" | "heldOnLabel">): string {
  if (heldOnLabel === null) return "";
  return `These are the examples of version ${examplesVersion}. The online evaluation runs version ${runningVersion} until the ${heldOnLabel} label moves.`;
}

export type ReviewExampleRow = Readonly<{
  annotationId: string;
  /** What was judged, on one line; empty when the person may not read it. */
  text: string;
  expected: string;
  note: string;
}>;

export function exampleRowsOf(examples: EvaluationReviews["examples"]): ReviewExampleRow[] {
  return examples.map(({ annotationId, variables, expected, note }) => ({
    annotationId,
    text: Object.values(variables).join(" ").replace(/\s+/g, " ").trim(),
    expected: describeAnnotationCorrection(expected),
    note,
  }));
}
