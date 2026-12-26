/**
 * The words and the first answer of the form that corrects one evaluation result.
 * Spec: modules/trace/specs/trace-evaluation-correction.feature
 */
import type { AnnotationCorrection } from "@langwatch/annotation-contract";
import type { ReviewExamplesHeld, ReviewResult } from "@langwatch/evaluation-contract";

/** The labels a category result can be corrected to: the judge's own, without the one it gave. */
export function otherLabelsOf({ labels, answer }: Pick<ReviewResult, "labels" | "answer">) {
  return labels.filter((label) => label !== answer.label);
}

/** Whether the answer picked can be saved: one the judge can give, and did not already give. */
export function canSaveCorrection({
  result: { answer, range },
  correction,
}: {
  result: Pick<ReviewResult, "answer" | "range">;
  correction: AnnotationCorrection | null;
}): boolean {
  if (correction === null) return false;
  const { passed, label, score } = correction;
  if (passed !== undefined) return passed !== answer.passed;
  if (label !== undefined) return label.trim() !== "" && label !== answer.label;
  if (score === undefined || score === answer.score) return false;
  return range === null || (score >= range.min && score <= range.max);
}

/** What the form opens on: the person's own correction, else the only other answer there is. */
export function firstCorrectionOf(result: ReviewResult): AnnotationCorrection | null {
  if (result.correction) return result.correction.correction;
  if (result.kind === "pass_fail") return { passed: !result.answer.passed };
  if (result.kind !== "category") return null;
  const [only, ...rest] = otherLabelsOf(result);
  return only !== undefined && rest.length === 0 ? { label: only } : null;
}

/** When a change to the examples reaches an online evaluation that runs a deploy label. */
function onceLabelMovesOf({ heldOnLabel, version }: ReviewExamplesHeld): string {
  return `once the ${heldOnLabel} label points at version ${version}.`;
}

/** What a removal left in use, said only while a deploy label keeps the example there. */
export function removedWordsOf(held: ReviewExamplesHeld): string | null {
  return held.heldOnLabel === null
    ? null
    : `The online evaluation stops reading it ${onceLabelMovesOf(held)}`;
}

/** What was kept once the judge gave up the example made from the correction. */
export function takenOffWordsOf(held: ReviewExamplesHeld): string {
  const saved = "Saved as an annotation. This judge no longer has it as an example.";
  const left = removedWordsOf(held);
  return left ? `${saved} ${left}` : saved;
}

/** What was kept, and whether the online evaluation already reads the new example. */
export function savedWordsOf(held: ReviewExamplesHeld | null): string {
  if (!held) return "Saved as an annotation.";
  const saved = `Saved as an annotation and as example ${held.count} of this judge.`;
  if (held.heldOnLabel === null) return saved;
  return `${saved} It takes effect ${onceLabelMovesOf(held)}`;
}
