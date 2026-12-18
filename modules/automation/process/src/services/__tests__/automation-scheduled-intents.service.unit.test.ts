/**
 * The graph-alert heartbeat and the value sweep share one schedule.
 * Spec: modules/automation/specs/trigger-query-value-alerts.feature.
 */
import type { GraphTriggerSweepCandidate } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { GraphTriggerHeartbeatService } from "../../features/graph-alert/services/graph-trigger-heartbeat.service.ts";
import {
  AutomationScheduledIntentsService,
  type AutomationValueAlerts,
} from "../automation-scheduled-intents.service.ts";

const GRAPH: GraphTriggerSweepCandidate = {
  triggerId: "graph-alert",
  projectId: "project-1",
  reason: "heartbeat-absence",
};

describe("AutomationScheduledIntentsService", () => {
  describe("given a value sweep that cannot list its candidates", () => {
    /** @scenario "A value sweep that fails leaves the graph alerts of its tick checked" */
    it("still answers the graph-alert candidates of the tick", async () => {
      const service = AutomationScheduledIntentsService.create({
        heartbeat: createApiFixture<GraphTriggerHeartbeatService>({ decide: async () => [GRAPH] }),
        graphActivity: undefined,
        valueAlerts: createApiFixture<AutomationValueAlerts>({
          sweep: {
            decide: async () => {
              throw new Error("Postgres timed out");
            },
          },
        }),
      });

      const candidates = await service.decideGraphTriggerHeartbeat({
        now: Temporal.Instant.fromEpochMilliseconds(1_700_000_000_000),
      });

      expect(candidates).toEqual([GRAPH]);
    });
  });
});
