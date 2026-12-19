import { redactedText, redactSecretFragments } from "@langwatch/evaluation-contract";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";

import type { SimulationStoredErrorRow } from "../repositories/simulation-stored-error.repository.ts";

/**
 * The run with its error redacted, its reasoning when the run errored, and each errored
 * evaluation's details; everything else as it was.
 */
export function redactedSimulationRun(row: SimulationStoredErrorRow): SimulationStoredErrorRow {
  return {
    ...row,
    error: redactedText(row.error),
    reasoning: row.status === ScenarioRunStatus.ERROR ? redactedText(row.reasoning) : row.reasoning,
    evaluationDetails: row.evaluationDetails.map((details, index) =>
      row.evaluationStatuses[index] === "error" ? redactSecretFragments(details) : details,
    ),
  };
}
