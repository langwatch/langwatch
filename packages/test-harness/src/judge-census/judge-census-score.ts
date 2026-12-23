import type { JudgeCensusCase, JudgeCensusGroup } from "./judge-census-cases.ts";

/** One judge's answer to one case on one rerun; no verdict when it failed or skipped. */
export type JudgeCensusAnswer = { id: string; rerun: number; verdict: boolean | undefined };

/** A group's score: answered share, accuracy, balanced accuracy and cases whose verdict moved. */
export type JudgeCensusGroupScore = {
  group: JudgeCensusGroup;
  calls: number;
  unanswered: number;
  correct: number;
  accuracy: number | null;
  balancedAccuracy: number | null;
  /** Cases answered both ways over their reruns. */
  unstableCases: number;
};

/** Mean of the true-positive and true-negative rates, over the labelled answers given. */
function balanced(pairs: readonly { expected: boolean; verdict: boolean }[]): number | null {
  const positives = pairs.filter((pair) => pair.expected);
  const negatives = pairs.filter((pair) => !pair.expected);
  const rates = [positives, negatives]
    .filter((side) => side.length > 0)
    .map((side) => side.filter((pair) => pair.verdict === pair.expected).length / side.length);
  return rates.length === 0 ? null : rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
}

/** Scores answers against the cases' labels, group by group. */
export function scoreJudgeCensus({
  cases,
  answers,
}: {
  cases: readonly JudgeCensusCase[];
  answers: readonly JudgeCensusAnswer[];
}): JudgeCensusGroupScore[] {
  const byId = new Map(cases.map((entry) => [entry.id, entry]));
  const groups = [...new Set(cases.map((entry) => entry.group))];
  return groups.map((group) => {
    const mine = answers.filter((answer) => byId.get(answer.id)?.group === group);
    const labelled = mine.flatMap((answer) => {
      const expected = byId.get(answer.id)?.expected;
      return expected === undefined || answer.verdict === undefined
        ? []
        : [{ expected, verdict: answer.verdict }];
    });
    const correct = labelled.filter((pair) => pair.expected === pair.verdict).length;
    const verdictsById = new Map<string, Set<boolean>>();
    for (const answer of mine) {
      if (answer.verdict === undefined) continue;
      const seen = verdictsById.get(answer.id) ?? new Set<boolean>();
      seen.add(answer.verdict);
      verdictsById.set(answer.id, seen);
    }
    return {
      group,
      calls: mine.length,
      unanswered: mine.filter((answer) => answer.verdict === undefined).length,
      correct,
      accuracy: labelled.length === 0 ? null : correct / labelled.length,
      balancedAccuracy: balanced(labelled),
      unstableCases: [...verdictsById.values()].filter((seen) => seen.size > 1).length,
    };
  });
}
