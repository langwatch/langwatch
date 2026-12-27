import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";

/** What one import command holds at most: enough to share its inserts, little enough to queue. */
const EVALUATIONS_PER_COMMAND = 1_000;
const CHARACTERS_PER_COMMAND = 4_000_000;

/** The evaluations in order, cut where a command would grow past either bound. */
export function evaluationImportBatches(
  evaluations: readonly ReportEvaluationCommandData[],
): ReportEvaluationCommandData[][] {
  const batches: ReportEvaluationCommandData[][] = [];
  let batch: ReportEvaluationCommandData[] = [];
  let characters = 0;
  for (const evaluation of evaluations) {
    const size = JSON.stringify(evaluation).length;
    const isFull =
      batch.length >= EVALUATIONS_PER_COMMAND || characters + size > CHARACTERS_PER_COMMAND;
    if (batch.length > 0 && isFull) {
      batches.push(batch);
      batch = [];
      characters = 0;
    }
    batch.push(evaluation);
    characters += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}
