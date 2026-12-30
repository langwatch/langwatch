/**
 * What an evaluator's numeric score counts, for the ones whose score is not a 0 to 1 grade.
 * Taken from each evaluator's result description in the evaluator catalogue.
 */
export type EvaluationScoreScale =
  | Readonly<{ kind: "count"; noun: string }>
  | Readonly<{ kind: "range"; max: number }>;

const SCALES: Readonly<Record<string, EvaluationScoreScale>> = {
  "presidio/pii_detection": { kind: "count", noun: "found" },
  "langevals/competitor_blocklist": { kind: "count", noun: "mentioned" },
  "azure/content_safety": { kind: "range", max: 7 },
};

/**
 * The evaluator's own scale, or undefined when the score is read by its size alone. A severity
 * comes with no label; a judge's answer under the same type has one, and its score is 0 or 1.
 */
export function evaluationScoreScaleOf({
  evaluatorType,
  label,
}: {
  evaluatorType: string | null | undefined;
  label?: string | null | undefined;
}): EvaluationScoreScale | undefined {
  const scale = evaluatorType ? SCALES[evaluatorType] : undefined;
  return scale?.kind === "range" && label ? undefined : scale;
}

/** A count score as words: "2 found", "nothing found". */
export function countWordsOf({ count, noun }: { count: number; noun: string }): string {
  return count === 0 ? `nothing ${noun}` : `${count} ${noun}`;
}
