import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { historyBatches } from "@langwatch/eventing";

/** What one import command holds at most: enough to share its inserts, little enough to queue. */
const EVALUATIONS_PER_COMMAND = 1_000;
const CHARACTERS_PER_COMMAND = 4_000_000;

/** The evaluations in order, cut where a command would pass a bound or cover too many weeks. */
export function evaluationImportBatches(
  evaluations: readonly ReportEvaluationCommandData[],
): ReportEvaluationCommandData[][] {
  return historyBatches({
    items: evaluations,
    maxItems: EVALUATIONS_PER_COMMAND,
    maxCharacters: CHARACTERS_PER_COMMAND,
    charactersOf: (evaluation) => JSON.stringify(evaluation).length,
    timesMsOf: ({ occurredAt }) => [occurredAt],
  });
}
