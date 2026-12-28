/**
 * Passed and failed among evaluations that reached a verdict. Skipped, errored,
 * still-running and score-only evaluations have none, so they never count
 * towards a total that reads as "passed out of judged".
 */
export interface EvaluationVerdictTally {
  judged: number;
  passed: number;
  failed: number;
}

export function tallyEvaluationVerdicts({
  evaluations,
}: {
  evaluations: readonly { passed: boolean | null }[];
}): EvaluationVerdictTally {
  const passed = evaluations.filter((evaluation) => evaluation.passed === true).length;
  const failed = evaluations.filter((evaluation) => evaluation.passed === false).length;
  return { judged: passed + failed, passed, failed };
}

/** The dot beside a tally: red when any failed, green when all judged passed. */
export function verdictDotColor({ tally }: { tally: EvaluationVerdictTally }): string {
  return tally.failed > 0 ? "red.solid" : "green.solid";
}
