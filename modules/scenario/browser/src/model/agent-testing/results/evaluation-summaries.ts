/**
 * What the evaluator results of a run say: one result, the failed evaluator, and
 * one evaluator over every scenario. Pass/fail reads Pass/Fail or a pass rate;
 * score reads its number or mean; an error counts apart; the rest is skipped.
 * @see specs/features/agent-testing/results-tabs.feature
 */

import { ScenarioRunStatus, type ScenarioEvaluationResult } from "@langwatch/scenario-contract";

export type RunEvaluation = ScenarioEvaluationResult;

/** What an evaluator measures: a verdict, or a number. */
export type EvaluatorKind = "passfail" | "score";

/** The shape every row of a results table carries its evaluations in. */
export type RunWithEvaluations = {
  results?: { evaluations?: RunEvaluation[] | null } | null;
};

export function evaluationsOf(run: RunWithEvaluations): RunEvaluation[] {
  return run.results?.evaluations ?? [];
}

/**
 * True when a run is still waiting for its evaluators to report: the judge
 * decided, and the results are not recorded yet.
 */
export function isAwaitingEvaluations(run: { status: ScenarioRunStatus }): boolean {
  return run.status === ScenarioRunStatus.PENDING_EVALUATION;
}

/**
 * True when a run has evaluators: results already recorded, or results still
 * owed. A run that will never receive any reads false, so a table can leave
 * the Evaluators column out rather than draw it empty.
 */
export function runHasEvaluators(run: RunWithEvaluations & { status: ScenarioRunStatus }): boolean {
  return isAwaitingEvaluations(run) || evaluationsOf(run).length > 0;
}

/**
 * What one result measures, or null when it measured nothing: a skipped
 * result and an error carry neither a verdict nor a number.
 */
export function evaluationKind(evaluation: RunEvaluation): EvaluatorKind | null {
  if (
    evaluation.status === "passed" ||
    evaluation.status === "failed" ||
    evaluation.passed !== undefined
  ) {
    return "passfail";
  }
  if (evaluation.status === "scored" || evaluation.score !== undefined) {
    return "score";
  }
  return null;
}

/** True when a result fails the run it belongs to. */
export function failsRun(evaluation: RunEvaluation): boolean {
  return evaluation.required && (evaluation.status === "failed" || evaluation.status === "error");
}

/**
 * The name of the required evaluator that failed the run, or null when none
 * did. The first one in the order the evaluators ran, when several failed.
 */
export function failedRequiredEvaluatorName(evaluations: readonly RunEvaluation[]): string | null {
  const failed = evaluations.find(failsRun);
  return failed ? failed.name : null;
}

/** One evaluator over every scenario run of a run. */
export interface EvaluatorSummary {
  evaluatorId: string;
  name: string;
  /** Null when the evaluator measured nothing on any scenario of the run. */
  kind: EvaluatorKind | null;
  /** 0 to 100 over the scenarios it passed or failed; null for a score. */
  passRate: number | null;
  /** The mean of its scores; null for a pass or fail evaluator. */
  meanScore: number | null;
  /** How many scenario runs gave it something to read. */
  counted: number;
  /** How many scenario runs left it nothing to read. */
  skipped: number;
  /** How many scenario runs it failed on with an error. */
  errored: number;
  /** The distinct labels it gave with no score, the most frequent first. */
  labels: string[];
}

/** The running count of one evaluator across the runs read so far. */
interface EvaluatorTally {
  name: string;
  passed: number;
  failed: number;
  scores: number[];
  skipped: number;
  errored: number;
  labels: Map<string, number>;
}

function tallyEvaluation({
  tally,
  evaluation,
}: {
  tally: EvaluatorTally;
  evaluation: RunEvaluation;
}): void {
  tally.name = evaluation.name;
  if (evaluation.status === "error") {
    tally.errored += 1;
    return;
  }
  const kind = evaluationKind(evaluation);
  if (kind === "passfail") {
    const passed = evaluation.passed ?? evaluation.status === "passed";
    if (passed) tally.passed += 1;
    else tally.failed += 1;
  } else if (kind === "score" && evaluation.score !== undefined) {
    tally.scores.push(evaluation.score);
  } else if (evaluation.label) {
    tally.labels.set(evaluation.label, (tally.labels.get(evaluation.label) ?? 0) + 1);
  } else {
    tally.skipped += 1;
  }
}

function summaryOfTally({
  evaluatorId,
  tally,
}: {
  evaluatorId: string;
  tally: EvaluatorTally;
}): EvaluatorSummary {
  const verdicts = tally.passed + tally.failed;
  let kind: EvaluatorKind | null = null;
  if (verdicts > 0) {
    kind = "passfail";
  } else if (tally.scores.length > 0) {
    kind = "score";
  }
  const scoreSum = tally.scores.reduce((sum, score) => sum + score, 0);
  return {
    evaluatorId,
    name: tally.name,
    kind,
    passRate: verdicts > 0 ? (tally.passed / verdicts) * 100 : null,
    meanScore: kind === "score" ? scoreSum / tally.scores.length : null,
    counted: verdicts + tally.scores.length,
    skipped: tally.skipped,
    errored: tally.errored,
    labels: [...tally.labels.entries()]
      .toSorted((left, right) => right[1] - left[1])
      .map(([label]) => label),
  };
}

/**
 * One summary per evaluator, in the order the evaluators first appear across
 * the runs. The name is the one the most recent result carries, so a renamed
 * evaluator reads by its current name.
 */
export function summarizeEvaluations({
  runs,
}: {
  runs: readonly RunWithEvaluations[];
}): EvaluatorSummary[] {
  const tallies = new Map<string, EvaluatorTally>();

  for (const run of runs) {
    for (const evaluation of evaluationsOf(run)) {
      const tally = tallies.get(evaluation.evaluatorId) ?? {
        name: evaluation.name,
        passed: 0,
        failed: 0,
        scores: [],
        skipped: 0,
        errored: 0,
        labels: new Map<string, number>(),
      };
      tallyEvaluation({ tally, evaluation });
      tallies.set(evaluation.evaluatorId, tally);
    }
  }

  return [...tallies.entries()].map(([evaluatorId, tally]) =>
    summaryOfTally({ evaluatorId, tally }),
  );
}
