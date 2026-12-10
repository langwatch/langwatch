/**
 * The runs a capped suite run holds back, shown in the run view as Queued rows beside the runs
 * that started, so the run reads as the whole plan.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import {
  ScenarioRunStatus,
  simulationRunMetadataSchema,
  type ScenarioRunData,
} from "@langwatch/scenario-contract";
import type { SuiteRunHeldBackRun } from "@langwatch/suite-contract";

/** What a held-back row says in place of a time and a cost. */
export const HELD_BACK_RUN_LABEL = "Waiting for a free slot";

/** Whether this row stands for a run the suite run has not queued yet. */
export function isHeldBackRun(run: ScenarioRunData): boolean {
  return run.metadata?.heldBack === true;
}

/**
 * The runs plus one Queued row per held-back run that has not reported yet. A run that reported
 * is shown as itself, so its row stops waiting the moment it is queued. A held-back row sorts
 * with the latest run of its batch, or at `now` for a batch with none yet.
 */
export function withHeldBackRuns({
  runs,
  heldBack,
  now,
}: {
  runs: ScenarioRunData[];
  heldBack: readonly SuiteRunHeldBackRun[];
  now: number;
}): ScenarioRunData[] {
  const reported = new Set(runs.map((run) => run.scenarioRunId));
  const waiting = heldBack.filter((run) => !reported.has(run.scenarioRunId));
  if (waiting.length === 0) return runs;

  const latestOfBatch = new Map<string, number>();
  for (const run of runs) {
    latestOfBatch.set(
      run.batchRunId,
      Math.max(latestOfBatch.get(run.batchRunId) ?? 0, run.timestamp),
    );
  }

  return [
    ...runs,
    ...waiting.map((run): ScenarioRunData => ({
      scenarioId: run.scenarioId,
      batchRunId: run.batchRunId,
      scenarioRunId: run.scenarioRunId,
      name: run.name ?? null,
      description: null,
      metadata: simulationRunMetadataSchema.parse({
        heldBack: true,
        langwatch: { targetReferenceId: run.targetReferenceId, targetType: run.targetType },
      }),
      status: ScenarioRunStatus.QUEUED,
      results: null,
      messages: [],
      timestamp: latestOfBatch.get(run.batchRunId) ?? now,
      durationInMs: 0,
    })),
  ];
}
