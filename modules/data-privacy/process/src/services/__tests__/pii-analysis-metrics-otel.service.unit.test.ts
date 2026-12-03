import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  PiiAnalysisMetricsOtelService,
  PII_ANALYSIS_DURATION_METRIC_NAME,
  PII_ANALYSIS_STATUS_METRIC_NAME,
  PII_CHECKS_METRIC_NAME,
  PII_EVALUATION_MODEL_FAILURES_METRIC_NAME,
  PII_MODEL_REDACTION_FAILURES_METRIC_NAME,
  PII_REDACTION_MODEL_EVALUATOR_TYPE,
  PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME,
} from "../pii-analysis-metrics-otel.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature. Names and
 * labels are pinned as literals, read by name outside this repository:
 * an unwritten series renders empty, reading as "no PII checks" not "moved".
 */
describe("given the PII analysis metrics pushed over OTLP", () => {
  const metrics = createRecordingMeterProvider();

  beforeEach(() => metrics.install());
  afterEach(() => metrics.uninstall());

  /** @scenario "An operator can see the analysis calls from either process" */
  it("writes the application's three series under the application's names", () => {
    expect(PII_CHECKS_METRIC_NAME).toBe("pii_checks");
    expect(PII_ANALYSIS_DURATION_METRIC_NAME).toBe("evaluation_duration_milliseconds");
    expect(PII_ANALYSIS_STATUS_METRIC_NAME).toBe("evaluation_status_counter");
    expect(PII_REDACTION_MODEL_EVALUATOR_TYPE).toBe("pii_redaction_model");
  });

  /** @scenario "An operator can see the analysis calls from either process" */
  it("counts one analysis call per method, under the method label", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisCalled("pii_redaction_model");
    adapter.analysisCalled("pii_redaction_model");

    expect(metrics.valueOf("pii_checks", { method: "pii_redaction_model" })).toBe(2);
  });

  /** @scenario "An operator can see the analysis calls from either process" */
  it("counts each outcome separately, so an all-error batch cannot read as load", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisFinished("processed");
    adapter.analysisFinished("error");
    adapter.analysisFinished("error");

    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "pii_redaction_model",
        status: "error",
      }),
    ).toBe(2);
    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "pii_redaction_model",
        status: "processed",
      }),
    ).toBe(1);
  });

  /** @scenario "Each PII redaction model call leaves one usage log line" */
  it("times and counts a PII redaction model call under its own evaluator label", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisObserved(1_200);
    adapter.analysisFinished("skipped");

    expect(
      metrics.valuesOf("evaluation_duration_milliseconds", {
        evaluator_type: "pii_redaction_model",
      }),
    ).toEqual([1_200]);
    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "pii_redaction_model",
        status: "skipped",
      }),
    ).toBe(1);
  });

  /** @scenario "A failed redaction step is counted and logged at error for the alert" */
  it("counts failed redaction steps by reason", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.redactionFailed("timeout");
    adapter.redactionFailed("timeout");
    adapter.redactionFailed("not_accepted");

    expect(PII_MODEL_REDACTION_FAILURES_METRIC_NAME).toBe("pii_model_redaction_failures");
    expect(metrics.valueOf("pii_model_redaction_failures", { reason: "timeout" })).toBe(2);
    expect(metrics.valueOf("pii_model_redaction_failures", { reason: "not_accepted" })).toBe(1);
  });

  it("counts failed evaluator checks by reason, apart from redaction steps", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.evaluationFailed("throttled");

    expect(PII_EVALUATION_MODEL_FAILURES_METRIC_NAME).toBe("pii_evaluation_model_failures");
    expect(metrics.valueOf("pii_evaluation_model_failures", { reason: "throttled" })).toBe(1);
    expect(metrics.valueOf("pii_model_redaction_failures", { reason: "throttled" }) ?? 0).toBe(0);
  });

  /** @scenario "A long text sent again is cleared from the first answer, not sent to the model again" */
  it("counts every text cleared from an earlier model answer", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.modelRepeatsHeld(2);
    adapter.modelRepeatsHeld(0);
    adapter.modelRepeatsHeld(1);

    expect(PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME).toBe("pii_redaction_model_repeats_held");
    expect(metrics.valueOf("pii_redaction_model_repeats_held", {})).toBe(3);
  });
});
