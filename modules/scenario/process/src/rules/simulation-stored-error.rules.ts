import { redactedText, redactSecretFragments } from "@langwatch/evaluation-contract";

import type { SimulationStoredErrorRow } from "../repositories/simulation-stored-error.repository.ts";

/** The run with its error redacted, and each errored evaluation's details; others as they were. */
export function redactedSimulationRun(row: SimulationStoredErrorRow): SimulationStoredErrorRow {
  return {
    ...row,
    error: redactedText(row.error),
    evaluationDetails: row.evaluationDetails.map((details, index) =>
      row.evaluationStatuses[index] === "error" ? redactSecretFragments(details) : details,
    ),
  };
}
