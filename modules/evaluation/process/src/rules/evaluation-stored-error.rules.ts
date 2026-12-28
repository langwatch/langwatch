import { redactedText } from "@langwatch/evaluation-contract";

import type { EvaluationStoredErrorRow } from "../repositories/evaluation-stored-error.repository.ts";

/** The run with its error texts redacted; a judge's explanation is redacted only on an error. */
export function redactedEvaluationRun(row: EvaluationStoredErrorRow): EvaluationStoredErrorRow {
  return {
    ...row,
    error: redactedText(row.error),
    errorDetails: redactedText(row.errorDetails),
    lastAttemptError: redactedText(row.lastAttemptError),
    details: row.status === "error" ? redactedText(row.details) : row.details,
  };
}
