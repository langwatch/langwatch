/**
 * Which version of an online evaluation's evaluator a review reads: the latest, which its examples
 * change, the one a deploy label holds it on, and the one that judged a result (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import {
  EvaluatorNotFoundError,
  EvaluatorVersionNotFoundError,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";

import { reviewedJudgeOf, type ReviewedJudge } from "../../../rules/evaluation-review.rules.ts";

type ReviewedEvaluatorDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "getById" | "atLabelOrLatest">;
}>;

type EvaluatorStanding = Readonly<{
  /** The latest version, which takes and gives up examples. */
  latestJudge: ReviewedJudge;
  latestVersion: number | null;
  /** The version the online evaluation runs: the one at its deploy label, else the latest. */
  runningVersion: number | null;
}>;

export class ReviewedEvaluatorService {
  static create(deps: ReviewedEvaluatorDeps): ReviewedEvaluatorService {
    return new ReviewedEvaluatorService(deps);
  }

  private constructor(private readonly deps: ReviewedEvaluatorDeps) {}

  /** Where the evaluator stands now; a monitor carries it at its label, so the latest is read. */
  async standingOf(monitor: MonitorWithEvaluator | undefined): Promise<EvaluatorStanding> {
    if (!monitor?.evaluator) {
      return { latestJudge: { kind: "no_judge" }, latestVersion: null, runningVersion: null };
    }
    const { evaluator, evaluatorLabel: label = null } = monitor;
    const [latest, running] = await Promise.all([
      this.deps.evaluators.atLabelOrLatest({
        evaluator: { ...evaluator, version: null },
        label: null,
      }),
      this.deps.evaluators.atLabelOrLatest({ evaluator, label }),
    ]);
    return {
      latestJudge: reviewedJudgeOf(latest),
      latestVersion: latest.version ?? null,
      runningVersion: running.version ?? null,
    };
  }

  /** The judge as it was when it gave the result, whose labels a correction picks from. */
  async judgeOf({
    run,
    monitor,
  }: {
    run: EvaluationRunData;
    monitor: MonitorWithEvaluator | undefined;
  }): Promise<ReviewedJudge> {
    const evaluator = monitor?.evaluator;
    const version = run.evaluatorVersion ?? null;
    if (!evaluator || version === null || evaluator.version === version) {
      return reviewedJudgeOf(evaluator);
    }
    const { id, projectId } = evaluator;
    try {
      return reviewedJudgeOf(await this.deps.evaluators.getById({ id, projectId, version }));
    } catch (error) {
      const isGone =
        error instanceof EvaluatorNotFoundError || error instanceof EvaluatorVersionNotFoundError;
      if (!isGone) throw error;
      return reviewedJudgeOf(evaluator);
    }
  }
}
