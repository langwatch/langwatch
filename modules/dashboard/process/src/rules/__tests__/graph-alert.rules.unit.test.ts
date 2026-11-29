/**
 * @vitest-environment node
 */
import type { Trigger } from "@langwatch/automation-contract";
import { graphAlertSchema } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import { readGraphAlert } from "../graph-alert.rules.ts";

function triggerWith(actionParams: Record<string, unknown>): Trigger {
  const at = new Date("2026-01-01T00:00:00Z");
  return {
    id: "trigger-1",
    projectId: "project-1",
    name: "Alert",
    action: "SEND_EMAIL",
    triggerKind: "ALERT",
    actionParams,
    filters: {},
    filterQuery: null,
    active: true,
    deleted: false,
    pausedReason: null,
    pausedAt: null,
    message: null,
    alertType: "WARNING",
    customGraphId: "graph-1",
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    createdAt: at,
    updatedAt: at,
    lastRunAt: null,
  };
}

describe("readGraphAlert()", () => {
  describe("given a trigger whose rule is complete", () => {
    it("reads an alert the graphs.getById output accepts", () => {
      const reading = readGraphAlert(
        triggerWith({ threshold: 5, operator: "gt", timePeriod: 15, seriesName: "0/a/b" }),
      );

      expect(reading.kind).toBe("complete");
      expect(graphAlertSchema.validate(reading.kind === "complete" ? reading.alert : null)).toBe(
        true,
      );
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
      expect(readGraphAlert(triggerWith(actionParams))).toEqual({ kind: "incomplete" });
    });
  });
});
