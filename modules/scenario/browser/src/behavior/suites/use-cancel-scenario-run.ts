/**
 * Hook for cancelling scenario runs via event-sourcing.
 * @see specs/features/suites/cancel-queued-running-jobs.feature
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */

import { scenarioClient } from "@langwatch/scenario-client";
import { isCancellableStatus } from "@langwatch/scenario-contract";
import { isSuiteSetId } from "@langwatch/suite-contract";
import { useCallback } from "react";

import { api } from "../scenario-api.ts";

export { isCancellableStatus };

/** Parameters for cancelling a single scenario run. */
export interface CancelRunParams {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
  scenarioRunId: string;
  scenarioId: string;
}

/** Parameters for cancelling all remaining runs in a batch. */
export interface CancelBatchParams {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
}

/**
 * Hook providing cancel mutations for scenario runs.
 */
export function useCancelScenarioRun({
  onCancelJobSuccess,
  onCancelJobError,
  onCancelBatchSuccess,
  onCancelBatchError,
}: {
  onCancelJobSuccess?: () => void;
  onCancelJobError?: (error: { message: string }) => void;
  onCancelBatchSuccess?: () => void;
  onCancelBatchError?: (error: { message: string }) => void;
} = {}) {
  const utils = scenarioClient.useUtils();
  const invalidateRuns = () => {
    void utils.scenarios.getRunState.invalidate();
    void utils.scenarios.getBatchRunData.invalidate();
    void utils.scenarios.getSuiteRunData.invalidate();
  };

  const cancelJobMutation = scenarioClient.scenarios.cancelJob.useMutation({
    onSuccess: (result) => {
      invalidateRuns();
      if (result.cancelled) {
        onCancelJobSuccess?.();
      } else {
        onCancelJobError?.({
          message: "Job could not be cancelled — it may have already completed",
        });
      }
    },
    onError: (error) => {
      onCancelJobError?.(error);
    },
  });

  const cancelBatchRunMutation = scenarioClient.scenarios.cancelBatchRun.useMutation({
    onSuccess: () => {
      invalidateRuns();
      onCancelBatchSuccess?.();
    },
    onError: (error) => {
      onCancelBatchError?.(error);
    },
  });

  // A capped suite run holds runs back that the scenario store has not seen yet: only the suite
  // run itself can keep them from being queued.
  const cancelSuiteRunMutation = api.suites.cancelRun.useMutation({
    onSuccess: () => {
      invalidateRuns();
      onCancelBatchSuccess?.();
    },
    onError: (error) => {
      onCancelBatchError?.(error);
    },
  });

  const cancelJob = useCallback(
    (params: CancelRunParams) => {
      cancelJobMutation.mutate(params);
    },
    [cancelJobMutation],
  );

  const cancelBatchRun = useCallback(
    (params: CancelBatchParams) => {
      if (isSuiteSetId(params.scenarioSetId)) {
        cancelSuiteRunMutation.mutate(params);
        return;
      }
      cancelBatchRunMutation.mutate(params);
    },
    [cancelBatchRunMutation, cancelSuiteRunMutation],
  );

  return {
    cancelJob,
    cancelBatchRun,
    isCancellingJob: cancelJobMutation.isPending,
    isCancellingBatch: cancelBatchRunMutation.isPending || cancelSuiteRunMutation.isPending,
  };
}
