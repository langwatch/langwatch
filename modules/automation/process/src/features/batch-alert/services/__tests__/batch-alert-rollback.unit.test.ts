/**
 * @see modules/automation/specs/trigger-batch-alerts.feature
 * A rollback to the release before batch alerts: its value alert sweep, frozen here as it shipped,
 * never checks a stored batch alert, so no flag has to be turned off first (ADR-263).
 */
import { batchAlertRuleSchema, parseValueAlertRule } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { valueAlertActionParams } from "../../../../rules/value-alert.rules.ts";
import { batchTrigger } from "./batch-alert.fixture.ts";

/** The value alert rule as the release before batch alerts parsed it. */
const previousReleaseRuleSchema = z.object({
  operator: z.enum(["gt", "lt", "gte", "lte", "eq"]),
  threshold: z.number().finite(),
  timePeriod: z.number().int().min(1).max(10_080),
  minResults: z.number().int().min(0).default(20),
  cooldownMinutes: z.number().int().min(0).max(10_080).default(60),
});

/** Whether that release's sweep checks a trigger: a value query whose stored rule parses. */
function previousReleaseSweepChecks(trigger: {
  query?: string | null;
  matchPlan?: { shape: string } | null;
  actionParams: Record<string, unknown>;
}): boolean {
  const isValueQuery = !!trigger.query && trigger.matchPlan?.shape === "value";
  return isValueQuery && previousReleaseRuleSchema.validate(trigger.actionParams);
}

describe("a stored batch alert under the release before batch alerts", () => {
  /** @scenario "A rollback never checks a stored batch alert on a timer" */
  it("is left out of that release's value alert sweep, even over an earlier window", () => {
    const rule = batchAlertRuleSchema.parse({
      operator: "lt",
      threshold: 0.9,
      timePeriod: 1440,
      batch: { metric: "pass_rate" },
    });
    const stored = {
      ...batchTrigger(),
      actionParams: valueAlertActionParams({
        base: { members: ["a@example.com"], timePeriod: 60, operator: "gt" },
        rule,
      }),
    };

    expect(stored.actionParams).not.toHaveProperty("timePeriod");
    expect(stored.actionParams).toMatchObject({ members: ["a@example.com"], operator: "lt" });
    expect(previousReleaseSweepChecks(stored)).toBe(false);
    expect(parseValueAlertRule(stored.actionParams)).toMatchObject({
      batch: { metric: "pass_rate" },
    });
  });

  /** @scenario "A rollback never checks a stored batch alert on a timer" */
  it("still sweeps a value alert over a rolling window", () => {
    const windowed = {
      ...batchTrigger(),
      actionParams: valueAlertActionParams({
        base: { members: ["a@example.com"], batch: { metric: "pass_rate" } },
        rule: {
          operator: "lt",
          threshold: 0.9,
          timePeriod: 60,
          minResults: 20,
          cooldownMinutes: 60,
        },
      }),
    };

    expect(windowed.actionParams).not.toHaveProperty("batch");
    expect(previousReleaseSweepChecks(windowed)).toBe(true);
  });
});
