import { redactedText } from "@langwatch/evaluation-contract";

import type { ExperimentStoredErrorRow } from "../repositories/experiment-stored-error.repository.ts";

/** The result with its error texts redacted; a judge's details are redacted only on an error. */
export function redactedExperimentResult(row: ExperimentStoredErrorRow): ExperimentStoredErrorRow {
  return {
    ...row,
    targetError: redactedText(row.targetError),
    evaluationDetails:
      row.evaluationStatus === "error"
        ? redactedText(row.evaluationDetails)
        : row.evaluationDetails,
  };
}
