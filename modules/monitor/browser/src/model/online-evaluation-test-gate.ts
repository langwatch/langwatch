/**
 * When Test it may run. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */

/**
 * Why a picked evaluator is not tested yet: Test it runs the version read here, and a save would
 * run another one. Undefined when both are the same version.
 */
export function versionBlockedReason({
  version,
  uses,
}: {
  version: number | null | undefined;
  uses: Readonly<{
    value: string | undefined;
    labels: readonly Readonly<{ label: string; version: number }>[];
    latestVersion: number | null;
  }>;
}): string | undefined {
  const labelled = uses.labels.find((row) => row.label === uses.value)?.version;
  const runs = labelled ?? uses.latestVersion;
  if (!version || !runs || runs === version) return undefined;
  return `Test it would run v${version}, and you picked v${runs}. Save your changes to test v${runs}.`;
}

/** Why Run cannot start yet, in words the panel shows; undefined when it can. */
export function testBlockedReason({
  isQueryConfirmed,
  hasJudgeIssues,
}: {
  isQueryConfirmed: boolean;
  hasJudgeIssues: boolean;
}): string | undefined {
  if (!isQueryConfirmed) return "Test it runs once the query parses.";
  if (hasJudgeIssues) return "Finish How to judge to test it.";
  return undefined;
}
