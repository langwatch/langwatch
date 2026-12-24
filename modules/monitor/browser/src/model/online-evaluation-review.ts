/**
 * How the Review tab reads: the agreement number, a batch's progress and each result's review.
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import type {
  ReviewBatch,
  ReviewBatchSummary,
  ReviewCounts,
  ReviewedAnswer,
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

/** Which version it reviewed and who did: "Version 3, by Ann and Ben". */
export function batchFactsOf({
  evaluatorVersion,
  people,
}: Pick<ReviewBatchSummary, "evaluatorVersion" | "people">): string {
  const names = new Intl.ListFormat("en-GB").format(people);
  const version = evaluatorVersion === null ? [] : [`Version ${evaluatorVersion}`];
  return [...version, ...(names ? [`by ${names}`] : [])].join(", ");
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
    return passed ? { text: "Pass", palette: "green" } : { text: "Fail", palette: "red" };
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
