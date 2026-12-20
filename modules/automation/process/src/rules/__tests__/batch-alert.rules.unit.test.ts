/**
 * @see modules/automation/specs/trigger-batch-alerts.feature
 * The pure half of a batch alert: each metric's value, the window order, and the message words.
 */
import type { BatchAlertMetric } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import {
  batchAlertGroupKey,
  batchAlertPeriodLabel,
  batchAlertShownValues,
  isEarlierBatchWindow,
  readBatchAlertValue,
} from "../batch-alert.rules.ts";

const HOUR_MS = 3_600_000;
const END = Date.parse("2026-12-19T03:00:00Z");

type Counts = Parameters<typeof readBatchAlertValue>[0]["window"];

function countsOf(overrides: Partial<Counts> = {}): Counts {
  return {
    status: "judged",
    judged: 12,
    passed: 3,
    withVerdict: 4,
    averageScore: 0.25,
    ...overrides,
  };
}

describe("readBatchAlertValue", () => {
  /** @scenario "Each metric reads its value from the settled window" */
  it("reads each metric's value from the window", () => {
    const window = countsOf();
    const value = (metric: BatchAlertMetric, read: Counts) =>
      readBatchAlertValue({ metric, window: read });

    expect(value("pass_rate", window)).toEqual({ kind: "value", value: 0.75 });
    expect(value("average_score", window)).toEqual({ kind: "value", value: 0.25 });
    expect(value("judged", window)).toEqual({ kind: "value", value: 12 });
    expect(value("stopped", window)).toEqual({ kind: "value", value: 0 });
    for (const status of ["capped", "limited", "failed"] as const) {
      expect(value("stopped", { ...window, status })).toEqual({ kind: "value", value: 1 });
    }
    const empty = countsOf({ withVerdict: 0, passed: 0, averageScore: null });
    expect(value("pass_rate", empty)).toEqual({ kind: "no_value" });
    expect(value("average_score", empty)).toEqual({ kind: "no_value" });
  });
});

describe("isEarlierBatchWindow", () => {
  /** @scenario "A late or redelivered window never resolves a later window's incident" */
  it("is true only for a window that ended before this one", () => {
    const earlier = batchAlertGroupKey({ periodEndMs: END - HOUR_MS });
    const later = batchAlertGroupKey({ periodEndMs: END + HOUR_MS });

    expect(isEarlierBatchWindow({ groupKey: earlier, periodEndMs: END })).toBe(true);
    expect(isEarlierBatchWindow({ groupKey: later, periodEndMs: END })).toBe(false);
    expect(
      isEarlierBatchWindow({
        groupKey: batchAlertGroupKey({ periodEndMs: END }),
        periodEndMs: END,
      }),
    ).toBe(false);
    expect(isEarlierBatchWindow({ groupKey: "series:a", periodEndMs: END })).toBe(false);
  });
});

describe("the words a batch alert's message reads", () => {
  /** @scenario "A batch alert fires once when a settled window's pass rate is under its line" */
  it("names the window and reads a pass rate in percent", () => {
    expect(batchAlertPeriodLabel({ periodStartMs: END - HOUR_MS, periodEndMs: END })).toBe(
      "batch of 19 Dec, 02:00 to 03:00 UTC",
    );
    expect(batchAlertShownValues({ metric: "pass_rate", value: 0.636_36, threshold: 0.9 })).toEqual(
      { value: 63.6, threshold: 90 },
    );
    expect(batchAlertShownValues({ metric: "judged", value: 8, threshold: 100 })).toEqual({
      value: 8,
      threshold: 100,
    });
  });
});
