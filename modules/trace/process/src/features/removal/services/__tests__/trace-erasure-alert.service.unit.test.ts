/**
 * A failed erasure waits for a Retry that only a person can press, so our own alerts read it
 * by these names (ADR-217). Spec: modules/trace/specs/trace-removal.feature.
 */
import type * as observabilityModule from "@langwatch/observability";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => logged,
}));

// This package may run with `isolate: false`: reset so the import below binds the mock.
vi.resetModules();

const { TraceErasureAlertService } = await import("../trace-erasure-alert.service.ts");

describe("given an erasure request on which evaluation gives up", () => {
  const metrics = createRecordingMeterProvider();

  beforeEach(() => {
    metrics.install();
    logged.error.mockClear();
  });
  afterEach(() => metrics.uninstall());

  describe("when the failure is recorded", () => {
    /** @scenario Every failed erasure is counted and logged for our own alerts */
    it("counts it for evaluation and logs one error line that names the request", () => {
      TraceErasureAlertService.create().recordFailure({
        organizationId: "acme",
        failure: {
          requestId: "request-1",
          projectId: "support-agent",
          owner: "evaluation",
          chunkIndex: 0,
          failedAt: 100,
        },
      });

      expect(metrics.valueOf("trace_erasure_failures_total", { owner: "evaluation" })).toBe(1);
      expect(logged.error).toHaveBeenCalledExactlyOnceWith(
        {
          requestId: "request-1",
          organizationId: "acme",
          projectId: "support-agent",
          owner: "evaluation",
          chunkIndex: 0,
        },
        "a GDPR erasure request failed and waits for a retry",
      );
    });
  });
});
