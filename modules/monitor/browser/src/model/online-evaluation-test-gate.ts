/**
 * When Test it may run. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type { JudgeWrite } from "./online-evaluation-judge.ts";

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
  write,
  savedCodeEvaluatorId,
  isCodeChanged,
}: {
  isQueryConfirmed: boolean;
  hasJudgeIssues: boolean;
  write: JudgeWrite;
  savedCodeEvaluatorId: string | undefined;
  isCodeChanged: boolean;
}): string | undefined {
  if (!isQueryConfirmed) return "Test it runs once the query parses.";
  if (hasJudgeIssues) return "Finish How to judge to test it.";
  if (write.type === "code" && !savedCodeEvaluatorId) {
    return "Code runs from a saved version. Save the evaluation to test its code.";
  }
  if (write.type === "code" && isCodeChanged) {
    return "Code runs from a saved version. Save your changes to test them.";
  }
  return undefined;
}
