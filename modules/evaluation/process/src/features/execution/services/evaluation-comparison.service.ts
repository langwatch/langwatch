/**
 * Judges a comparison through `ModelProviderApi.judgeStructured` (ADR-291): once, or twice with
 * the candidates in reversed order, on the model the comparison names.
 * @see specs/experiments/comparison.feature
 */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import type {
  EvaluatorApi,
  EvaluatorTypes,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";

import {
  type ComparisonCandidate,
  type ComparisonData,
  comparisonOf,
  comparisonRequestOf,
  comparisonResultOf,
  type ComparisonSettings,
  type ComparisonVerdict,
  comparisonVerdictOf,
  isPairwiseEvaluator,
  labelledCandidatesOf,
  orderedCandidatesOf,
  pairwiseResultOf,
} from "../../../rules/evaluation-comparison.rules.ts";
import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { EvaluationJudgeFailureService } from "./evaluation-judge-failure.service.ts";

/** The feature the judge calls name in the spend ledger; the comparison's own model runs. */
const COMPARISON_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const COMPARISON_TIMEOUT_MS = 120_000;

type EvaluationComparisonDeps = Readonly<{
  models: Pick<ModelProviderApi, "judgeStructured" | "assertEvaluatorModelEnabled">;
  evaluators: Pick<EvaluatorApi, "augmentResult">;
}>;

type ComparisonRun = Readonly<{
  projectId: string;
  evaluatorType: EvaluatorTypes;
  data: Record<string, unknown>;
  settings: Record<string, unknown> | undefined;
  droppedCategories: string[];
  signal: AbortSignal | undefined;
  onlineEvaluation: OnlineEvaluationSpendReference | undefined;
  /** A queued run makes one attempt and hands a passing failure back to its queue. */
  isQueued: boolean;
}>;

type ComparisonPass =
  | { kind: "judged"; verdict: ComparisonVerdict; costUsd: number | undefined }
  | { kind: "failed"; result: CausedEvaluationResult; costUsd: number | undefined };

export class EvaluationComparisonService {
  static create(deps: EvaluationComparisonDeps): EvaluationComparisonService {
    return new EvaluationComparisonService(deps);
  }

  private readonly failures = EvaluationJudgeFailureService.create();

  private constructor(private readonly deps: EvaluationComparisonDeps) {}

  async run(run: ComparisonRun): Promise<SingleEvaluationResult> {
    const { settings, data } = comparisonOf(run);
    const ordered = orderedCandidatesOf({ settings, data });
    if (ordered.length < 2) {
      const details = `A comparison needs at least 2 candidates with an answer (got ${ordered.length}).`;
      return { status: "skipped", details };
    }
    const { projectId, evaluatorType, droppedCategories } = run;
    await this.deps.models.assertEvaluatorModelEnabled({ projectId, model: settings.model });

    const orders = settings.swap_and_reconcile ? [ordered, ordered.toReversed()] : [ordered];
    const passes = passesOf(
      await Promise.allSettled(
        orders.map((candidates) => this.judge({ run, settings, data, candidates })),
      ),
    );
    return this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: run.data,
      settings: run.settings,
      droppedCategories,
      result: {
        ...resultOf({
          passes,
          verdictsAs: (verdicts) =>
            isPairwiseEvaluator(evaluatorType)
              ? pairwiseResultOf({ verdicts, candidates: data.candidates })
              : comparisonResultOf({ verdicts }),
        }),
        ...costOf(passes),
      },
    });
  }

  private async judge({
    run: { projectId, signal, onlineEvaluation, isQueued },
    settings,
    data,
    candidates,
  }: {
    run: ComparisonRun;
    settings: ComparisonSettings;
    data: ComparisonData;
    candidates: readonly ComparisonCandidate[];
  }): Promise<ComparisonPass> {
    const { model, temperature, reasoning_effort: reasoningEffort } = settings;
    const labelled = labelledCandidatesOf(candidates);
    const { system, user, schema } = comparisonRequestOf({ settings, data, candidates: labelled });
    try {
      const { object, costUsd } = await this.deps.models.judgeStructured({
        projectId,
        featureKey: COMPARISON_FEATURE_KEY,
        model,
        system,
        messages: [{ role: "user", content: [{ type: "text", text: user }] }],
        schema,
        timeoutMs: COMPARISON_TIMEOUT_MS,
        temperature,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(signal ? { signal } : {}),
        ...(isQueued ? { maxRetries: 0 } : {}),
        ...(onlineEvaluation ? { onlineEvaluation } : {}),
      });
      const verdict = comparisonVerdictOf({ answer: object, candidates: labelled });
      return { kind: "judged", verdict, costUsd: costUsd ?? undefined };
    } catch (error) {
      const result = this.failures.resultOf({ error, queued: isQueued, projectId, model });
      const costUsd = "cost" in result ? result.cost?.amount : undefined;
      return { kind: "failed", result, costUsd };
    }
  }
}

/**
 * Every pass, or the failure one of them threw. A queued run is judged again after a passing
 * failure, so that failure carries what the answered pass cost.
 */
function passesOf(settled: readonly PromiseSettledResult<ComparisonPass>[]): ComparisonPass[] {
  const passes = settled.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  const [thrown] = settled.flatMap((one) => (one.status === "rejected" ? [one] : []));
  if (!thrown) return passes;
  const error: unknown = thrown.reason;
  if (error instanceof EvaluatorExecutionError) error.spentUsd = costOf(passes).cost?.amount;
  throw error;
}

/**
 * The verdicts reconciled; one unusable answer leaves the row without a verdict. A refused call is
 * told before an answer that names no winner, so its cause is seen.
 */
function resultOf({
  passes,
  verdictsAs,
}: {
  passes: readonly ComparisonPass[];
  verdictsAs: (
    verdicts: readonly [ComparisonVerdict, ComparisonVerdict?],
  ) => CausedEvaluationResult;
}): CausedEvaluationResult {
  const failed = passes.flatMap((pass) => (pass.kind === "failed" ? [pass.result] : []));
  const [toTell] = failed.toSorted((one, other) => refusedFirst(one) - refusedFirst(other));
  if (toTell) return withoutVerdict(toTell);
  const [first, reversed] = passes.flatMap((pass) =>
    pass.kind === "judged" ? [pass.verdict] : [],
  );
  if (!first) throw new Error("A comparison was answered without a judge call");
  return verdictsAs([first, reversed]);
}

const refusedFirst = ({ reason }: CausedEvaluationResult): number =>
  reason === "evaluator_no_verdict" ? 1 : 0;

/** An answer that names no winner is a row without a verdict, not a failed run. */
function withoutVerdict(result: CausedEvaluationResult): CausedEvaluationResult {
  if (result.reason !== "evaluator_no_verdict") return result;
  const details = "The judge answered without naming a winner, so this row has no verdict.";
  return { status: "skipped", details, reason: result.reason };
}

/** What the calls that report a price cost together. */
function costOf(passes: readonly ComparisonPass[]): {
  cost?: { currency: string; amount: number };
} {
  const amounts = passes.flatMap(({ costUsd }) => (costUsd === undefined ? [] : [costUsd]));
  if (amounts.length === 0) return {};
  const amount = amounts.reduce((sum, one) => sum + one, 0);
  return { cost: { currency: "USD", amount } };
}
