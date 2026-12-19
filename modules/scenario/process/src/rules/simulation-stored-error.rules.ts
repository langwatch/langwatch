import { redactedText, redactSecretFragments } from "@langwatch/evaluation-contract";

import type { SimulationStoredErrorRow } from "../repositories/simulation-stored-error.repository.ts";

/**
 * The run with its error and reasoning redacted, and each errored evaluation's details;
 * everything else as it was.
 */
export function redactedSimulationRun(row: SimulationStoredErrorRow): SimulationStoredErrorRow {
  return {
    ...row,
    error: redactedText(row.error),
    reasoning: redactedText(row.reasoning),
    evaluationDetails: row.evaluationDetails.map((details, index) =>
      row.evaluationStatuses[index] === "error" ? redactSecretFragments(details) : details,
    ),
  };
}
