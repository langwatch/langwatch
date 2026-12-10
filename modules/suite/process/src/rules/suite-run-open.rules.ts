import type { SuiteRunHeldBackRun, SuiteRunStateData } from "@langwatch/suite-contract";

/** The fold statuses a suite run holds before its last item lands. */
export const OPEN_SUITE_RUN_STATUSES: readonly string[] = ["PENDING", "IN_PROGRESS"];

export function isOpenSuiteRun(run: Pick<SuiteRunStateData, "Status">): boolean {
  return OPEN_SUITE_RUN_STATUSES.includes(run.Status);
}

/**
 * The runs one scenario set's open suite runs still hold back; a finished suite run holds none.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
export function heldBackRunsOfSet({
  runs,
  scenarioSetId,
}: {
  runs: readonly Pick<SuiteRunStateData, "Status" | "ScenarioSetId" | "HeldBackRuns">[];
  scenarioSetId: string;
}): SuiteRunHeldBackRun[] {
  return runs
    .filter((run) => run.ScenarioSetId === scenarioSetId && isOpenSuiteRun(run))
    .flatMap((run) => run.HeldBackRuns ?? []);
}
