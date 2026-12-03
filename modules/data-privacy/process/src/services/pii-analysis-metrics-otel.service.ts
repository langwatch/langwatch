import type { PiiEvaluationFailure } from "@langwatch/data-privacy-contract";
import {
  counter,
  histogram,
  type CounterHandle,
  type HistogramHandle,
} from "@langwatch/observability/metrics";

import type { PiiModelRedactionFailure } from "../rules/pii-redaction-model.rules.ts";

/** How a PII model text ended, as the counter labels it. */
export type PiiAnalysisOutcome = "processed" | "skipped" | "error";

/**
 * Series names and evaluator labels are pinned and read externally; renamed
 * series produce empty panels without error.
 */
export const PII_CHECKS_METRIC_NAME = "pii_checks";
export const PII_ANALYSIS_DURATION_METRIC_NAME = "evaluation_duration_milliseconds";
export const PII_ANALYSIS_STATUS_METRIC_NAME = "evaluation_status_counter";
/** The PII model's label on the duration and status series. */
export const PII_REDACTION_MODEL_EVALUATOR_TYPE = "pii_redaction_model";
export const PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME = "pii_redaction_model_repeats_held";
/** Redaction steps the PII model did not answer, by reason: each is retried, alerted on. */
export const PII_MODEL_REDACTION_FAILURES_METRIC_NAME = "pii_model_redaction_failures";
/** Evaluator and guardrail checks the model did not answer, by reason (ADR-211). */
export const PII_EVALUATION_MODEL_FAILURES_METRIC_NAME = "pii_evaluation_model_failures";

/** PII model counts and durations, pushed over OTLP. */
export class PiiAnalysisMetricsOtelService {
  static create(): PiiAnalysisMetricsOtelService {
    return new PiiAnalysisMetricsOtelService({
      checks: counter({
        name: PII_CHECKS_METRIC_NAME,
        description: "Number of PII checks for the given method",
      }),
      duration: histogram({
        name: PII_ANALYSIS_DURATION_METRIC_NAME,
        description: "Duration of evaluations in milliseconds",
      }),
      status: counter({
        name: PII_ANALYSIS_STATUS_METRIC_NAME,
        description: "Count of evaluations status results",
      }),
      redactionFailures: counter({
        name: PII_MODEL_REDACTION_FAILURES_METRIC_NAME,
        description: "PII redaction steps the PII model did not answer, retried, by reason",
      }),
      modelRepeatsHeld: counter({
        name: PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME,
        description:
          "Texts the PII redaction model cleared from an earlier answer, in a cleared span",
      }),
      evaluationFailures: counter({
        name: PII_EVALUATION_MODEL_FAILURES_METRIC_NAME,
        description: "PII evaluator and guardrail checks the PII model did not answer, by reason",
      }),
    });
  }

  private constructor(
    private readonly series: {
      checks: CounterHandle;
      duration: HistogramHandle;
      status: CounterHandle;
      redactionFailures: CounterHandle;
      modelRepeatsHeld: CounterHandle;
      evaluationFailures: CounterHandle;
    },
  ) {}

  analysisCalled(method: string): void {
    this.series.checks.inc({ method });
  }

  analysisObserved(durationMs: number): void {
    this.series.duration.observe(durationMs, {
      evaluator_type: PII_REDACTION_MODEL_EVALUATOR_TYPE,
    });
  }

  analysisFinished(outcome: PiiAnalysisOutcome): void {
    this.series.status.inc({ evaluator_type: PII_REDACTION_MODEL_EVALUATOR_TYPE, status: outcome });
  }

  redactionFailed(reason: PiiModelRedactionFailure): void {
    this.series.redactionFailures.inc({ reason });
  }

  evaluationFailed(reason: PiiEvaluationFailure): void {
    this.series.evaluationFailures.inc({ reason });
  }

  /** A span that held none adds nothing, so every cleared span may report its count. */
  modelRepeatsHeld(texts: number): void {
    if (texts > 0) this.series.modelRepeatsHeld.inc({}, texts);
  }
}
