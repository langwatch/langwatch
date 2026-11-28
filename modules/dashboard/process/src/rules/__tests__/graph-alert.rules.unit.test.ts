/**
 * @vitest-environment node
 */
import type { Trigger } from "@langwatch/automation-contract";
import { graphAlertSchema } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import { graphAlertOf } from "../graph-alert.rules.ts";

function triggerWith(actionParams: Record<string, unknown>): Trigger {
  return {
    id: "trigger-1",
    action: "SEND_EMAIL",
    alertType: "WARNING",
    actionParams,
  } as unknown as Trigger;
}

describe("graphAlertOf()", () => {
  describe("given a trigger whose rule is complete", () => {
    it("reads an alert the graphs.getById output accepts", () => {
      const alert = graphAlertOf(
        triggerWith({ threshold: 5, operator: "gt", timePeriod: 15, seriesName: "0/a/b" }),
      );

      expect(graphAlertSchema.safeParse(alert).success).toBe(true);
    });
  });

  describe("given a graph-linked trigger saved without its rule", () => {
    it.each([
      { stored: "no parameters", actionParams: {} },
      {
        stored: "null fields",
        actionParams: { threshold: null, operator: null, timePeriod: null },
      },
    ])("reads no alert for $stored", ({ actionParams }) => {
      expect(graphAlertOf(triggerWith(actionParams))).toBeUndefined();
    });
  });
});
