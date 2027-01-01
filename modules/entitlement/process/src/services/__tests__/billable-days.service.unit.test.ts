/**
 * The meter's days per project and kind, over the memory meter.
 * @see modules/entitlement/specs/entitlement-meter-counts.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryBillableEventsMeterRepository } from "../../repositories/memory/memory.billable-events-meter.repository.ts";
import { BillableDaysService } from "../billable-days.service.ts";

const SPAN = "lw.obs.trace.span_received";
const METERED = [
  { tenantId: "p-1", key: "a", instant: "2026-02-01T00:00:00Z", eventType: SPAN },
  { tenantId: "p-1", key: "a", instant: "2026-02-01T09:00:00Z", eventType: SPAN },
  { tenantId: "p-1", key: "b", instant: "2026-02-03T23:59:59Z", eventType: SPAN },
  {
    tenantId: "p-1",
    key: "c",
    instant: "2026-02-03T10:00:00Z",
    eventType: "lw.experiment_run.started",
  },
  {
    tenantId: "p-1",
    key: "d",
    instant: "2026-02-03T11:00:00Z",
    eventType: "lw.experiment_run.target_result",
  },
  { tenantId: "p-1", key: "e", instant: "2026-02-03T11:00:00Z", eventType: "made_up" },
  { tenantId: "p-1", key: "f", instant: "2026-01-31T23:59:59Z", eventType: SPAN },
  { tenantId: "p-9", key: "g", instant: "2026-02-03T11:00:00Z", eventType: SPAN },
];

describe("BillableDaysService.countDays", () => {
  describe("given events of several kinds on several days", () => {
    /** @scenario "The meter answers each project's days per kind" */
    it("counts each kind's distinct events per day from the first day asked", async () => {
      const meter = MemoryBillableEventsMeterRepository.create();
      for (const { tenantId, key, instant, eventType } of METERED) {
        await meter.insert({
          organizationId: "org-1",
          record: {
            organizationId: "org-1",
            tenantId,
            eventId: key,
            eventType,
            deduplicationKey: key,
            eventTimestamp: Temporal.Instant.from(instant).epochMilliseconds,
          },
        });
      }

      await expect(
        BillableDaysService.create({ meter }).countDays({
          organizationId: "org-1",
          projectIds: ["p-1"],
          fromDay: "2026-02-01",
        }),
      ).resolves.toEqual([
        { projectId: "p-1", category: "spans", day: "2026-02-01", count: 1 },
        { projectId: "p-1", category: "spans", day: "2026-02-03", count: 1 },
        { projectId: "p-1", category: "experiments", day: "2026-02-03", count: 2 },
      ]);
    });
  });
});
