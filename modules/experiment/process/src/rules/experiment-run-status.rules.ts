/** A run as `GET /runs/:runId` answers it, from what its progress fold holds. */
import type { RunStatusAnswer } from "@langwatch/experiment-contract";

import type { ExperimentRunProgressState } from "../repositories/experiment-run-fold.repository.ts";

/** Progress while the run goes, a summary or the failure's code once it finished. */
export function foldedRunStatusOf(runState: ExperimentRunProgressState): RunStatusAnswer {
  // The concurrency the run's plan fixed; a run started without a plan answers none.
  const concurrency =
    runState.concurrency !== undefined ? { concurrency: runState.concurrency } : {};
  const { status, progress, total, startedAt } = runState;
  if (status === "running" || status === "pending") {
    return { runId: runState.runId, status, progress, total, ...concurrency, startedAt };
  }

  const { finishedAt } = runState;
  if (status === "completed") {
    return {
      runId: runState.runId,
      status,
      progress,
      total,
      ...concurrency,
      startedAt,
      finishedAt,
      summary: runState.summary,
    };
  }

  if (status === "failed") {
    return {
      runId: runState.runId,
      status,
      progress,
      total,
      ...concurrency,
      startedAt,
      finishedAt,
      // The code, never the thrown message (ADR-045).
      error: runState.error,
      ...(runState.domainError ? { domainError: runState.domainError } : {}),
      ...(runState.traceId ? { traceId: runState.traceId } : {}),
    };
  }

  return {
    runId: runState.runId,
    status,
    progress,
    total,
    ...concurrency,
    startedAt,
    finishedAt,
  };
}
