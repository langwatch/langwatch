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

/** What the form opens on: the person's own correction, else the only other answer there is. */
export function firstCorrectionOf(result: ReviewResult): AnnotationCorrection | null {
  if (result.correction) return result.correction.correction;
  if (result.kind === "pass_fail") return { passed: !result.answer.passed };
  if (result.kind !== "category") return null;
  const [only, ...rest] = otherLabelsOf(result);
  return only !== undefined && rest.length === 0 ? { label: only } : null;
}

/** What was kept, and whether the online evaluation already reads the new example. */
export function savedWordsOf(held: ReviewExamplesHeld | null): string {
  if (!held) return "Saved as an annotation.";
  const saved = `Saved as an annotation and as example ${held.count} of this judge.`;
  if (held.heldOnLabel === null) return saved;
  return `${saved} It takes effect once the ${held.heldOnLabel} label points at version ${held.version}.`;
}
