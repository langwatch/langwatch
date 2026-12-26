import type {
  EvaluatorApi,
  EvaluatorTypes,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";

type EvaluationNativeRunDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "executeNative" | "augmentResult">;
  /** Absent on a process that composes no metrics registry. */
  telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
}>;

/** A built-in evaluator that runs in this process, with no analysis service behind it. */
export class EvaluationNativeRunService {
  static create(deps: EvaluationNativeRunDeps): EvaluationNativeRunService {
    return new EvaluationNativeRunService(deps);
  }

  private constructor(private readonly deps: EvaluationNativeRunDeps) {}

  /** The timed result, augmented so that a redaction or a drop at ingestion never hides a leak. */
  async run({
    builtInType,
    data,
    settings,
    droppedCategories,
  }: {
    builtInType: EvaluatorTypes;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    droppedCategories: string[];
  }): Promise<SingleEvaluationResult> {
    const nativeStart = performance.now();
    const nativeResult = await this.deps.evaluators.executeNative({
      evaluatorType: builtInType,
      data,
    });
    this.deps.telemetry?.record({
      evaluatorType: builtInType,
      status: nativeResult.status,
      durationMs: performance.now() - nativeStart,
    });

    return this.deps.evaluators.augmentResult({
      evaluatorType: builtInType,
      mappedData: data,
      settings,
      droppedCategories,
      result: nativeResult,
    });
  }
}
