import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PiiAnalysisMetricsOtelService,
  PII_ANALYSIS_DURATION_METRIC_NAME,
  PII_ANALYSIS_EVALUATOR_TYPE,
  PII_ANALYSIS_STATUS_METRIC_NAME,
  PII_CHECKS_METRIC_NAME,
  PII_REDACTION_MODEL_FALLBACKS_METRIC_NAME,
  PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME,
  PII_REDACTION_MODEL_SLOT_WAIT_METRIC_NAME,
} from "../pii-analysis-metrics-otel.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature. Names and
 * labels are pinned as literals, read by name outside this repository —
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
    expect(PII_ANALYSIS_EVALUATOR_TYPE).toBe("presidio/pii_detection");
  });

  /** @scenario "An operator can see the analysis calls from either process" */
  it("counts one analysis call per method, under the method label", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisCalled("presidio");
    adapter.analysisCalled("presidio");
    adapter.analysisCalled("google_dlp");

    expect(metrics.valueOf("pii_checks", { method: "presidio" })).toBe(2);
    expect(metrics.valueOf("pii_checks", { method: "google_dlp" })).toBe(1);
  });

  /** @scenario "An operator can see the analysis calls from either process" */
  it("observes the batch duration under the evaluator label the App uses", () => {
    PiiAnalysisMetricsOtelService.create().analysisObserved(42, "presidio");

    expect(
      metrics.valuesOf("evaluation_duration_milliseconds", {
        evaluator_type: "presidio/pii_detection",
      }),
    ).toEqual([42]);
  });

  /** @scenario "An operator can see the analysis calls from either process" */
  it("counts each outcome separately, so an all-error batch cannot read as load", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisFinished("processed", "presidio");
    adapter.analysisFinished("error", "presidio");
    adapter.analysisFinished("error", "presidio");

    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "presidio/pii_detection",
        status: "error",
      }),
    ).toBe(2);
    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "presidio/pii_detection",
        status: "processed",
      }),
    ).toBe(1);
  });

  /** @scenario "Each PII redaction model call leaves one usage log line" */
  it("times and counts a PII redaction model call under its own evaluator label", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.analysisObserved(1_200, "pii_redaction_model");
    adapter.analysisFinished("processed", "pii_redaction_model");

    expect(
      metrics.valuesOf("evaluation_duration_milliseconds", {
        evaluator_type: "pii_redaction_model",
      }),
    ).toEqual([1_200]);
    expect(
      metrics.valueOf("evaluation_status_counter", {
        evaluator_type: "pii_redaction_model",
        status: "processed",
      }),
    ).toBe(1);
  });

  /** @scenario "Each PII redaction model call leaves one usage log line" */
  it("counts PII redaction model fallbacks by reason", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.modelFellBack("timeout");
    adapter.modelFellBack("timeout");
    adapter.modelFellBack("error");

    expect(PII_REDACTION_MODEL_FALLBACKS_METRIC_NAME).toBe("pii_redaction_model_fallbacks");
    expect(metrics.valueOf("pii_redaction_model_fallbacks", { reason: "timeout" })).toBe(2);
    expect(metrics.valueOf("pii_redaction_model_fallbacks", { reason: "error" })).toBe(1);
  });

  /** @scenario "A fallback says which refusal it was and how large its batch was" */
  it("labels a fallback with its detail and its batch's size", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.modelFellBack("error", { detail: "http_5xx", characters: 8_000 });
    adapter.modelFellBack("unplaceable", { detail: "rebuild", characters: 8_001 });
    adapter.modelFellBack("too_long", { characters: 32_001 });
    adapter.modelFellBack("too_long", { characters: 110_001 });

    const fallbacks = "pii_redaction_model_fallbacks";
    expect(
      metrics.valueOf(fallbacks, { reason: "error", detail: "http_5xx", size: "8k_or_less" }),
    ).toBe(1);
    expect(metrics.valueOf(fallbacks, { detail: "rebuild", size: "8k_to_32k" })).toBe(1);
    expect(metrics.valueOf(fallbacks, { reason: "too_long", size: "32k_to_110k" })).toBe(1);
    expect(metrics.valueOf(fallbacks, { reason: "too_long", size: "over_110k" })).toBe(1);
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

  /** @scenario "Each split or check call records how long it queued for a slot" */
  it("observes each slot wait by context and outcome only", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    adapter.slotWaited({ context: "split", outcome: "granted", waitedMs: 600_000 });
    adapter.slotWaited({ context: "check", outcome: "timeout", waitedMs: 15_000 });

    const series = "pii_redaction_model_slot_wait_milliseconds";
    expect(PII_REDACTION_MODEL_SLOT_WAIT_METRIC_NAME).toBe(series);
    expect(metrics.valuesOf(series, { context: "split", outcome: "granted" })).toEqual([600_000]);
    expect(metrics.valuesOf(series, { context: "check", outcome: "timeout" })).toEqual([15_000]);
  });

  /** @scenario "A wait that ends without a slot still records how long it waited" */
  it("times a wait from its start until it ends", () => {
    vi.useFakeTimers();
    try {
      const waited = PiiAnalysisMetricsOtelService.create().slotWaitStarted("split");
      vi.advanceTimersByTime(5_000);
      waited("abandoned");

      expect(
        metrics.valuesOf("pii_redaction_model_slot_wait_milliseconds", {
          context: "split",
          outcome: "abandoned",
        }),
      ).toEqual([5_000]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario "The Presidio call counter starts at zero for every level" */
  it("starts the Presidio call counter at 0 for every level a batch can carry", () => {
    const adapter = PiiAnalysisMetricsOtelService.create();

    for (const level of ["essential", "strict", "custom", "unresolved"]) {
      expect(metrics.valueOf("pii_presidio_calls", { level })).toBe(0);
    }

    adapter.presidioCalled("strict");

    expect(metrics.valueOf("pii_presidio_calls", { level: "strict" })).toBe(1);
    expect(metrics.valueOf("pii_presidio_calls", { level: "essential" })).toBe(0);
  });
});
