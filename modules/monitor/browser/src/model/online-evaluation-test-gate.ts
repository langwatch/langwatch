/**
 * When Test it may run. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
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
