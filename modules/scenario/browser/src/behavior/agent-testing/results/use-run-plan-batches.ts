/**
 * The runs of one run plan inside the window, and the one the page is on.
 *
 * @see specs/features/agent-testing/results-tabs.feature
 */

import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { scenarioClient } from "@langwatch/scenario-client";
import { isSuiteSetId, MAX_HELD_BACK_BATCH_RUNS } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";
import { useMemo } from "react";

import type { Period } from "../../../model/analytics/period.ts";
import { anyHeldBackWaiting, withHeldBackRuns } from "../../../model/suite/held-back-runs.ts";
import {
  type BatchRun,
  computeBatchRunSummary,
  computeIterationMap,
  groupRunsByBatchId,
} from "../../../model/suite/run-history-transforms.ts";
import { api } from "../../scenario-api.ts";
import { useRunHistoryPagination } from "../../suites/use-run-history-pagination.ts";
import { batchNote, type RunPlan } from "./run-plans.ts";
import { runTitle } from "./run-titles.ts";

export type RunPlanBatches = ReturnType<typeof useRunPlanBatches>;

/** How often the held-back runs are read again while some wait, for a stop or a missed event. */
const HELD_BACK_POLL_MS = 5_000;
export type RunPlanSelection = ReturnType<typeof useSelectedBatch>;

export function useRunPlanBatches({
  plan,
  period,
  isSseConnected,
}: {
  plan: RunPlan;
  period: Period;
  /** While the live stream is up the fallback polling stands down. */
  isSseConnected: boolean;
}) {
  const { project } = useOrganizationTeamProject();
  const startDateMs = period.startDate.epochMilliseconds;

  const pagination = useRunHistoryPagination({
    scenarioSetId: plan.scenarioSetId,
    startDateMs,
    sseConnected: isSseConnected,
  });

  // The run number counts the runs of the window, so the newest run of the
  // window carries the count itself. No upper bound, for the same reason
  // useRunHistoryPagination sends none: the pinned `period.endDate` would
  // hold the count at page load while the list keeps growing, and the run
  // numbers would stop matching the rows.
  const { data: batchCount } = scenarioClient.scenarios.getScenarioSetBatchRunCount.useQuery(
    {
      projectId: project?.id ?? "",
      scenarioSetId: plan.scenarioSetId,
      startDate: startDateMs,
    },
    { enabled: !!project },
  );

  // A capped suite run's runs not queued yet have no run of their own: the suite run lists them,
  // and keeps those a stop closed unqueued, asked after by the runs the window shows.
  const batchRunIds = useMemo(
    () =>
      [...new Set(pagination.allRuns.map((run) => run.batchRunId))].slice(
        0,
        MAX_HELD_BACK_BATCH_RUNS,
      ),
    [pagination.allRuns],
  );
  const { data: heldBack } = api.suites.getHeldBackRuns.useQuery(
    { projectId: project?.id ?? "", scenarioSetId: plan.scenarioSetId, batchRunIds },
    {
      enabled: !!project && isSuiteSetId(plan.scenarioSetId),
      refetchInterval: (query) =>
        anyHeldBackWaiting(query.state.data ?? []) ? HELD_BACK_POLL_MS : false,
    },
  );

  const batchRuns = useMemo(
    () =>
      groupRunsByBatchId({
        runs: withHeldBackRuns({
          runs: pagination.allRuns,
          heldBack: heldBack ?? [],
          now: nowInstant().epochMilliseconds,
        }),
      }),
    [pagination.allRuns, heldBack],
  );

  return {
    ...pagination,
    batchRuns,
    totalBatchCount: batchCount?.count ?? null,
  };
}

/** The run the address holds, or the newest one when it holds none. */
function findSelectedBatch({
  batchRuns,
  batchRunId,
}: {
  batchRuns: BatchRun[];
  batchRunId: string | null;
}): BatchRun | null {
  if (!batchRunId) return batchRuns[0] ?? null;
  return batchRuns.find((batch) => batch.batchRunId === batchRunId) ?? null;
}

export function useSelectedBatch({
  batches,
  batchRunId,
}: {
  batches: RunPlanBatches;
  batchRunId: string | null;
}) {
  const { batchRuns, totalBatchCount } = batches;

  // The address may hold no run yet. The newest run of the plan is what the
  // page opens on, without pushing an address nobody asked for.
  const selectedBatch = useMemo(
    () => findSelectedBatch({ batchRuns, batchRunId }),
    [batchRuns, batchRunId],
  );

  const summary = useMemo(
    () => (selectedBatch ? computeBatchRunSummary({ batchRun: selectedBatch }) : null),
    [selectedBatch],
  );

  const iterationMap = useMemo(
    () => computeIterationMap({ scenarioRuns: selectedBatch?.scenarioRuns ?? [] }),
    [selectedBatch],
  );

  const selectedIndex = selectedBatch ? batchRuns.indexOf(selectedBatch) : -1;

  return {
    selectedBatch,
    // The address names a run the window does not hold: one that has not
    // reported its first scenario yet, or one older than the window.
    awaitedBatchRunId: batchRunId && !selectedBatch ? batchRunId : null,
    summary,
    iterationMap,
    title: selectedBatch
      ? runTitle({
          index: Math.max(selectedIndex, 0),
          totalCount: totalBatchCount,
          loadedCount: batchRuns.length,
        })
      : null,
    note: selectedBatch ? batchNote(selectedBatch.scenarioRuns) : null,
    isBatchRunning: !!summary && summary.inProgressCount + summary.queuedCount > 0,
  };
}
