import type { SuiteRunHeldBackRun, SuiteRunStateData } from "@langwatch/suite-contract";

/** The fold statuses a suite run holds before its last item lands. */
export const OPEN_SUITE_RUN_STATUSES: readonly string[] = ["PENDING", "IN_PROGRESS"];

export function isOpenSuiteRun(run: Pick<SuiteRunStateData, "Status">): boolean {
  return OPEN_SUITE_RUN_STATUSES.includes(run.Status);
}

/**
 * The runs one scenario set's suite runs held back, each suite run once however many reads
 * found it: an open one's runs still waiting, and any one's runs it closed before queueing. A
 * finished suite run has no run left waiting.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
export function heldBackRunsOfSet({
  runs,
  scenarioSetId,
}: {
  runs: readonly Pick<
    SuiteRunStateData,
    "Status" | "ScenarioSetId" | "BatchRunId" | "HeldBackRuns"
  >[];
  scenarioSetId: string;
}): SuiteRunHeldBackRun[] {
  const ofSet = new Map(
    runs.filter((run) => run.ScenarioSetId === scenarioSetId).map((run) => [run.BatchRunId, run]),
  );
  return [...ofSet.values()].flatMap((run) => {
    const heldBack = run.HeldBackRuns ?? [];
    return isOpenSuiteRun(run) ? heldBack : heldBack.filter((held) => held.closedStatus);
  });
}
